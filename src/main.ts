import { createClient, createAccount, generatePrivateKey } from "genlayer-js";
import * as L from "./ledger";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const same = (a: string, b: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const txLink = (h: string) => `<a class="mono" target="_blank" rel="noopener" href="${L.EXPLORER}/tx/${h}">${short(h)}</a>`;
const host = (u: string) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u; } };
const when = (s: number) => (s ? new Date(s * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");
const ago = (s: number) => {
  const d = Math.max(0, Date.now() / 1000 - s);
  if (d < 90) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  return `${Math.round(d / 86400)} d ago`;
};

const reader = L.readClient();
let writer: L.Client | null = null;
let me = "";
let mode: "studio" | "metamask" | "" = "";
let busy = false;
let claims: L.Claim[] = [];
let filter: "ALL" | L.Verdict = "ALL";
const running = new Set<string>(); // claim ids with a check in flight from this tab

// ------------------------------------------------------------------ wallet
const KEY = "factledger-studio-key";
const LAST = "factledger-last";

async function fund(addr: string) {
  // studionet faucet RPC (test GEN only)
  await fetch(L.CHAIN.rpcUrls.default.http[0], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [addr, 10 ** 20] }),
  });
}

async function useStudio() {
  let k = localStorage.getItem(KEY) as `0x${string}` | null;
  const fresh = !k;
  if (!k) { k = generatePrivateKey(); localStorage.setItem(KEY, k); }
  const acct = createAccount(k);
  writer = createClient({ chain: L.CHAIN, account: acct });
  me = acct.address;
  mode = "studio";
  localStorage.setItem(LAST, "studio");
  if (fresh) await fund(me).catch(() => {});
  await renderWallet();
  render();
}

async function useMetaMask() {
  const eth = (window as any).ethereum;
  if (!eth) return err("No browser wallet found. Use a Studio account instead — it works without any extension.");
  const [addr] = await eth.request({ method: "eth_requestAccounts" });
  writer = createClient({ chain: L.CHAIN, account: addr, provider: eth } as any);
  await writer.connect("studionet"); // adds / switches to the GenLayer Studio network
  me = addr;
  mode = "metamask";
  localStorage.setItem(LAST, "metamask");
  await renderWallet();
  render();
}

async function renderWallet() {
  const w = $("#wallet");
  if (!me) {
    w.innerHTML = `<b>Connect to register or check claims</b>
      <div class="btns"><button id="mm">Browser wallet</button><button id="st" class="ghost">Studio account</button></div>
      <span class="small">Reading needs no wallet. A Studio account is a throwaway studionet key generated and kept in this browser, auto-funded with test GEN.</span>`;
    $("#mm").onclick = () => useMetaMask().catch(err);
    $("#st").onclick = () => useStudio().catch(err);
    return;
  }
  const bal = await reader.getBalance({ address: me as L.Hex }).catch(() => null);
  const mine = claims.filter((c) => same(c.author, me)).length;
  w.innerHTML = `<div><b>${mode === "studio" ? "Studio account" : "Browser wallet"}</b> <span class="mono">${esc(me)}</span></div>
    <div>Balance: <b>${bal === null ? "—" : fmtGen(bal)}</b> · Your claims: <b>${mine}</b></div>
    <div class="btns">
      ${mode === "studio" ? `<button id="fund" class="ghost">Top up test GEN</button>` : ""}
      <button id="out" class="ghost">Disconnect</button>
    </div>
    <span class="small">Each write pays a tiny studionet fee in test GEN.</span>`;
  $("#out").onclick = () => { me = ""; writer = null; mode = ""; localStorage.removeItem(LAST); renderWallet(); render(); };
  if (mode === "studio") $("#fund").onclick = async () => { await fund(me); renderWallet(); };
}

const fmtGen = (wei: bigint) => `${(Number(wei) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 3 })} GEN`;

function err(e: unknown) {
  console.error(e);
  alert(String((e as Error)?.message ?? e).slice(0, 400));
}

// Status lines survive re-renders: keyed by element id ("st-<claim>" or "claim-status").
const statuses = new Map<string, { cls: string; html: string }>();
function setStatus(key: string, cls: string, html: string) {
  statuses.set(key, { cls, html });
  const el = document.getElementById(key);
  if (el) { el.className = cls; el.innerHTML = html; }
}
const appendStatus = (key: string, html: string) => {
  const s = statuses.get(key);
  if (s) setStatus(key, s.cls, s.html + html);
};
const statusAttrs = (key: string) => {
  const s = statuses.get(key);
  return `id="${key}" class="${s?.cls ?? "status"}"`;
};

/** Run a write, streaming tx hash + outcome into a status line. */
async function run(key: string, label: string, fn: (cb: (h: string) => void) => Promise<L.WriteResult>, slow = false) {
  if (!writer) { err("Connect a wallet or a Studio account first (top right)."); return null; }
  if (busy) { err("Another transaction from this tab is still running."); return null; }
  busy = true;
  setStatus(key, "status", mode === "metamask" ? `${label}… confirm in your wallet` : `${label}… signing with your Studio account`);
  try {
    const r = await fn((h) =>
      setStatus(key, "status", `<span class="spin"></span>${label}… tx ${txLink(h)} sent, waiting for validator consensus${slow ? ". Every validator is fetching the sources and grounding the quotes — this usually takes 1–3 minutes." : ""}`));
    setStatus(key, `status ${r.ok ? "ok" : "err"}`, r.ok ? `Done — validators ${r.consensus === "AGREE" ? "agreed" : "reached majority agreement"} · tx ${txLink(r.hash)}` : `Not applied: ${r.reason} · tx ${txLink(r.hash)}`);
    return r;
  } catch (e) {
    setStatus(key, "status err", esc(String((e as Error)?.message ?? e).slice(0, 300)));
    return null;
  } finally {
    busy = false;
  }
}

// ------------------------------------------------------------------ claims
async function loadClaims() {
  try {
    claims = await L.listClaims(reader);
  } catch (e) {
    $("#claims").innerHTML = `<p class="status err">Could not read the contract: ${esc(String((e as Error).message ?? e))}</p>`;
    return;
  }
  render();
  if (me) renderWallet().catch(() => {});
}

const VERDICTS: L.Verdict[] = ["TRUE", "FALSE", "DISPUTED", "UNVERIFIABLE", "UNCHECKED"];
const STANCE_LABEL: Record<string, string> = {
  SUPPORTS: "supports", REFUTES: "refutes", NOT_ADDRESSED: "doesn't settle it",
  UNGROUNDED: "quote not found in page", UNREACHABLE: "unreachable", TAINTED: "excluded: injection text",
};

function renderStats() {
  const n = (v: L.Verdict) => claims.filter((c) => c.verdict === v).length;
  const checks = claims.reduce((s, c) => s + c.checks, 0);
  $("#stats").innerHTML = `
    <div class="stat"><b>${claims.length}</b><span>claims</span></div>
    <div class="stat"><b>${checks}</b><span>consensus checks</span></div>
    ${VERDICTS.map((v) => `<div class="stat"><b class="vt ${v}">${n(v)}</b><span>${v.toLowerCase()}</span></div>`).join("")}`;
  $("#filters").innerHTML = (["ALL", ...VERDICTS] as const)
    .map((v) => `<button class="chip ${filter === v ? "on" : ""}" data-f="${v}">${v === "ALL" ? "All" : v.toLowerCase()}</button>`)
    .join("");
  document.querySelectorAll<HTMLButtonElement>("#filters .chip").forEach((b) => (b.onclick = () => { filter = b.dataset.f as any; render(); }));
}

function render() {
  renderStats();
  const q = $<HTMLInputElement>("#search").value.trim().toLowerCase();
  const shown = claims.filter((c) =>
    (filter === "ALL" || c.verdict === filter) &&
    (!q || [c.text, c.context, c.rationale, ...c.evidence.flatMap((e) => [e.url, e.quote])].join(" ").toLowerCase().includes(q)));
  const box = $("#claims");
  if (!claims.length) { box.innerHTML = `<p class="small">No claims yet. Register the first one below.</p>`; return; }
  if (!shown.length) { box.innerHTML = `<p class="small">No claims match.</p>`; return; }
  const open = new Set(Array.from(document.querySelectorAll<HTMLDetailsElement>("details.hist[open]")).map((d) => d.dataset.id));
  box.innerHTML = shown.map((c) => card(c, open.has(c.id))).join("");
  shown.forEach(wire);
}

function evidenceRows(c: L.Claim) {
  return `<ol class="evidence">${c.evidence.map((e, i) => {
    const checked = i < c.checked_sources && e.stance;
    const st = checked ? e.stance : "";
    const frag = e.quote ? `#:~:text=${encodeURIComponent(e.quote.slice(0, 120))}` : "";
    return `<li class="${st}">
      <div class="ev-head"><span class="sid">S${i + 1}</span>
        <a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer" title="${esc(e.url)}">${esc(host(e.url))}</a>
        ${st ? `<span class="stance ${st}">${STANCE_LABEL[st] ?? st}</span>` : `<span class="stance none">${c.verdict === "UNCHECKED" ? "not checked yet" : "added after last check"}</span>`}</div>
      ${e.quote ? `<blockquote>“${esc(e.quote)}”<a class="jump" href="${esc(e.url)}${frag}" target="_blank" rel="noopener noreferrer" title="Open the source with this quote highlighted">↗ see in source</a></blockquote>` : ""}
    </li>`;
  }).join("")}</ol>`;
}

function history(c: L.Claim, open: boolean) {
  if (!c.history.length) return "";
  const items = [...c.history].reverse().map((h, i) =>
    `<li><span class="v ${h.verdict}">${h.verdict}</span> <span>${when(h.at)}</span> <span class="small">· ${h.sources} source${h.sources === 1 ? "" : "s"}${i === 0 ? " · current" : ""}</span></li>`).join("");
  return `<details class="hist" data-id="${c.id}" ${open ? "open" : ""}><summary>Verdict history (${c.history.length})${c.attempts > c.checks ? ` · ${c.attempts - c.checks} inconclusive attempt${c.attempts - c.checks === 1 ? "" : "s"} not recorded` : ""}</summary><ol class="timeline">${items}</ol></details>`;
}

function card(c: L.Claim, histOpen: boolean) {
  const cd = L.cooldownLeft(c);
  const inFlight = running.has(c.id);
  const canAdd = c.evidence.length < L.MAX_SOURCES;
  const mine = same(c.author, me);
  return `<article class="card" id="claim-${c.id}">
    <div class="card-top">
      <span class="verdict ${c.verdict}">${c.verdict}</span>
      <div class="claim-text"><h3>${esc(c.text)}</h3>${c.context ? `<div class="ctx">Scope: ${esc(c.context)}</div>` : ""}</div>
      <a class="cid" href="#claim-${c.id}" title="Link to this claim">#${c.id}</a>
    </div>
    ${c.stale ? `<div class="stale">New evidence was added after the last verdict — re-check to include it.</div>` : ""}
    ${evidenceRows(c)}
    ${c.rationale ? `<p class="rationale"><b>Consensus rationale:</b> ${esc(c.rationale)}</p>` : ""}
    <div class="meta">
      <span>by <span class="mono">${short(c.author)}</span>${mine ? ` <span class="you">(you)</span>` : ""}</span>
      <span>registered ${when(c.created_at)}</span>
      ${c.last_checked_at ? `<span>last verdict ${ago(c.last_checked_at)}</span>` : ""}
      <span>${c.checks} check${c.checks === 1 ? "" : "s"}</span>
    </div>
    ${history(c, histOpen)}
    <div class="actions">
      <button id="chk-${c.id}" class="primary" ${inFlight || cd > 0 ? "disabled" : ""}>${inFlight ? "Checking…" : c.verdict === "UNCHECKED" ? "Run AI fact-check" : "Re-check"}</button>
      ${cd > 0 && !inFlight ? `<span class="small">Re-check opens in ${Math.ceil(cd / 60)} min (10-minute cooldown)</span>` : ""}
      ${canAdd ? `<div class="inline addsrc"><input id="url-${c.id}" placeholder="https://… add a source or counter-evidence" /><button id="add-${c.id}" class="ghost">Add source</button></div>`
               : `<span class="small">All ${L.MAX_SOURCES} source slots used.</span>`}
    </div>
    <div ${statusAttrs(`st-${c.id}`)}>${statuses.get(`st-${c.id}`)?.html ?? ""}</div>
  </article>`;
}

function wire(c: L.Claim) {
  const key = `st-${c.id}`;
  const btn = document.getElementById(`chk-${c.id}`);
  if (btn) btn.onclick = () => doCheck(c.id);
  const add = document.getElementById(`add-${c.id}`);
  if (add) add.onclick = async () => {
    const url = (document.getElementById(`url-${c.id}`) as HTMLInputElement).value.trim();
    if (!L.validUrl(url)) return err("A source must be a public https:// link");
    if (c.evidence.some((e) => e.url === url)) return err("That source is already attached");
    const r = await run(key, "Adding source", (cb) => L.addSource(writer!, c.id, url, cb));
    await loadClaims();
    if (r?.ok) appendStatus(key, c.verdict === "UNCHECKED" ? " · source attached." : " · source attached; the verdict is marked stale until re-checked.");
  };
}

async function doCheck(id: string) {
  if (!writer) return err("Connect a wallet or a Studio account first (top right).");
  const before = claims.find((x) => x.id === id)?.checks ?? 0;
  running.add(id);
  render();
  const r = await run(`st-${id}`, "Fact-checking", (cb) => L.checkClaim(writer!, id, cb), true);
  running.delete(id);
  await loadClaims();
  const c = claims.find((x) => x.id === id);
  if (r?.ok && c) {
    const recorded = c.checks > before;
    appendStatus(`st-${id}`, recorded
      ? ` · validators agreed: <span class="v ${c.verdict}">${c.verdict}</span>`
      : " · no source could be read, so nothing was recorded (INCONCLUSIVE). Try again after the cooldown.");
  }
}

// ---------------------------------------------------------------- register
const srcList = $("#src-list");
function addSrcInput(value = "") {
  if (srcList.children.length >= L.MAX_SOURCES) return;
  const row = document.createElement("div");
  row.className = "inline src-row";
  row.innerHTML = `<input name="src" type="url" placeholder="https://source-that-states-the-fact" value="${esc(value)}" />
    <button type="button" class="ghost rm" title="Remove">✕</button>`;
  (row.querySelector(".rm") as HTMLButtonElement).onclick = () => { if (srcList.children.length > 1) row.remove(); syncSrc(); };
  srcList.appendChild(row);
  syncSrc();
}
function syncSrc() {
  $<HTMLButtonElement>("#add-src").style.display = srcList.children.length >= L.MAX_SOURCES ? "none" : "";
}
$("#add-src").onclick = () => addSrcInput();
addSrcInput();

const form = $<HTMLFormElement>("#claim-form");
const textEl = form.querySelector<HTMLTextAreaElement>("[name=text]")!;
const ctxEl = form.querySelector<HTMLInputElement>("[name=context]")!;
textEl.oninput = () => { $("#text-count").textContent = `${textEl.value.trim().length} / ${L.MAX_CLAIM}`; dupeCheck(); };
ctxEl.oninput = () => dupeCheck();

let dupeTimer: number | undefined;
function dupeCheck() {
  clearTimeout(dupeTimer);
  dupeTimer = window.setTimeout(async () => {
    const t = textEl.value.trim();
    const d = $("#dupe");
    if (t.length < L.MIN_CLAIM) { d.innerHTML = ""; return; }
    const id = await L.findClaim(reader, t, ctxEl.value).catch(() => "");
    d.innerHTML = id ? `Already on the ledger as <a href="#claim-${id}">claim #${id}</a> — add a source or re-check it there instead.` : "";
  }, 600);
}

const EXAMPLES = [
  { text: "Python 3.10.0 was released on 4 October 2021.", context: "", sources: ["https://www.python.org/downloads/release/python-3100/"] },
  { text: "Python 3.9.0 was released in 2019.", context: "", sources: ["https://www.python.org/downloads/release/python-390/"] },
  { text: "PEP 8, Python's style guide, was created in 2001.", context: "", sources: ["https://peps.python.org/pep-0008/"] },
];
let exIdx = 0;
$("#example").onclick = () => {
  const ex = EXAMPLES[exIdx++ % EXAMPLES.length];
  textEl.value = ex.text; ctxEl.value = ex.context;
  srcList.innerHTML = ""; ex.sources.forEach((s) => addSrcInput(s));
  textEl.dispatchEvent(new Event("input"));
};

form.onsubmit = async (ev) => {
  ev.preventDefault();
  const text = textEl.value.trim(), context = ctxEl.value.trim();
  const sources = Array.from(form.querySelectorAll<HTMLInputElement>("[name=src]")).map((i) => i.value.trim()).filter(Boolean);
  const auto = form.querySelector<HTMLInputElement>("[name=autocheck]")!.checked;
  if (text.length < L.MIN_CLAIM || text.length > L.MAX_CLAIM) return err("The claim must be 15–400 characters.");
  if (!sources.length) return err("Add at least one source URL.");
  if (sources.some((s) => !L.validUrl(s))) return err("Every source must be a public https:// link.");
  if (new Set(sources).size !== sources.length) return err("The same source is listed twice.");
  const existing = await L.findClaim(reader, text, context).catch(() => "");
  if (existing) { location.hash = `claim-${existing}`; return err(`This claim is already registered as #${existing}.`); }
  const r = await run("claim-status", "Registering claim", (cb) => L.submitClaim(writer!, text, context, sources, cb));
  if (!r?.ok) return;
  const id = await L.findClaim(reader, text, context).catch(() => "");
  form.reset(); srcList.innerHTML = ""; addSrcInput(); $("#text-count").textContent = `0 / ${L.MAX_CLAIM}`; $("#dupe").innerHTML = "";
  await loadClaims();
  if (!id) { appendStatus("claim-status", " · registered (refresh if it does not show yet)"); return; }
  appendStatus("claim-status", ` · registered as <a href="#claim-${id}">claim #${id}</a>${auto ? " — fact-check started on its card above" : ""}`);
  document.getElementById(`claim-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  if (auto) await doCheck(id);
};

// -------------------------------------------------------------------- boot
$("#refresh").onclick = () => loadClaims();
$<HTMLInputElement>("#search").oninput = () => render();
const cl = $<HTMLAnchorElement>("#contract-link");
cl.href = `${L.EXPLORER}/address/${L.CONTRACT_ADDRESS}`;
cl.textContent = short(L.CONTRACT_ADDRESS);
setInterval(() => { if (!busy && !running.size) render(); }, 30_000); // keep cooldown labels fresh
(async () => {
  const last = localStorage.getItem(LAST);
  await loadClaims();
  if (last === "studio") await useStudio().catch(() => renderWallet());
  else await renderWallet();
  if (location.hash.startsWith("#claim-")) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "center" });
})();
