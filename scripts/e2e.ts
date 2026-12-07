// Scripted run of the app's flows on studionet, using the same src/ledger.ts
// functions the web app calls:  register -> check -> add_source -> re-check.
//
//   KEY_FILE=path/to/throwaway.key STEP=all|register|recheck npm run e2e
//
// The key file holds a throwaway studionet private key (never commit it).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createClient, createAccount } from "genlayer-js";
import * as L from "../src/ledger";

const OUT = process.env.OUT ?? "e2e-result.json";
const k = readFileSync(process.env.KEY_FILE!, "utf8").trim();
const acct = createAccount((k.startsWith("0x") ? k : `0x${k}`) as `0x${string}`);
const w = createClient({ chain: L.CHAIN, account: acct });
const r = L.readClient();
const log: Record<string, any> = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { caller: acct.address, txs: {} };
const save = () => writeFileSync(OUT, JSON.stringify(log, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

async function step(name: string, p: Promise<L.WriteResult>) {
  const res = await p;
  log.txs[name] = { hash: res.hash, ok: res.ok, exec: res.receipt?.txExecutionResultName, consensus: res.consensus };
  console.log(name, res.ok ? "ok" : "FAILED", res.hash, res.receipt?.result_name);
  save();
  if (!res.ok) throw new Error(`${name} failed`);
}

const A = { text: "Rust 1.0 was released on 15 May 2015.", context: "", sources: ["https://blog.rust-lang.org/2015/05/15/Rust-1.0.html"] };
const B = { text: "Python 3.11.0 was released on 24 October 2022.", context: "", sources: ["https://www.rust-lang.org/"] };
const B_EXTRA = "https://www.python.org/downloads/release/python-3110/";

async function idOf(c: typeof A, name: string) {
  let id = await L.findClaim(r, c.text, c.context);
  if (!id) { await step(`submit_${name}`, L.submitClaim(w, c.text, c.context, c.sources)); id = await L.findClaim(r, c.text, c.context); }
  return id;
}

async function main() {
  const stepName = process.env.STEP ?? "all";
  if (stepName === "checkA") {
    const a = await L.findClaim(r, A.text, A.context);
    await step("check_A", L.checkClaim(w, a));
    log.claimA = await L.getClaim(r, a);
    save();
    return;
  }
  if (stepName === "register" || stepName === "all") {
    await fetch("https://studio.genlayer.com/api", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [acct.address, 10 ** 20] }) });
    const a = await idOf(A, "A");
    await step("check_A", L.checkClaim(w, a));
    log.claimA = await L.getClaim(r, a);
    const b = await idOf(B, "B");
    await step("check_B", L.checkClaim(w, b));
    await step("add_source_B", L.addSource(w, b, B_EXTRA));
    log.claimB_before = await L.getClaim(r, b);
    log.claimB_id = b;
    save();
  }
  if (stepName === "recheck" || stepName === "all") {
    const b = log.claimB_id;
    const cl = await L.getClaim(r, b);
    const wait = L.cooldownLeft(cl);
    if (wait) { console.log(`cooldown: ${wait}s left`); return; }
    await step("recheck_B", L.checkClaim(w, b));
    log.claimB_after = await L.getClaim(r, b);
    save();
  }
  console.log("count", await L.claimCount(r));
}
main().catch((e) => { console.error(e); process.exit(1); });
