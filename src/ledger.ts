// Typed wrapper around the FactLedger Intelligent Contract on GenLayer studionet.
// Shared by the browser UI (src/main.ts) and the scripted end-to-end run
// (scripts/e2e.ts), so the scripted run exercises the same code path.
import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";

export const CONTRACT_ADDRESS = "0xDc80FD03feB2eC9D090a5D021BDf3518C02ebC55" as const;
export const EXPLORER = "https://explorer-studio.genlayer.com";
export const CONTRACT_REPO = "https://github.com/kashyapjii/genlayer-fact-ledger";
export const CHAIN = studionet;

export const MIN_CLAIM = 15;
export const MAX_CLAIM = 400;
export const MAX_CONTEXT = 300;
export const MAX_SOURCES = 4;
export const RECHECK_COOLDOWN = 600; // seconds, mirrors the contract

export type Client = ReturnType<typeof createClient>;
export type Hex = `0x${string}`;
export type Verdict = "UNCHECKED" | "TRUE" | "FALSE" | "DISPUTED" | "UNVERIFIABLE";
export type Stance = "" | "SUPPORTS" | "REFUTES" | "NOT_ADDRESSED" | "UNGROUNDED" | "UNREACHABLE" | "TAINTED";

export interface Evidence { url: string; stance: Stance; quote: string; }
export interface HistoryEntry { verdict: Verdict; at: number; sources: number; }
export interface Claim {
  id: string;
  author: string;
  text: string;
  context: string;
  verdict: Verdict;
  evidence: Evidence[];
  checked_sources: number;
  rationale: string;
  checks: number;
  attempts: number;
  created_at: number;
  last_checked_at: number;
  last_attempt_at: number; // not exposed by the contract view; derived below
  stale: boolean;
  history: HistoryEntry[];
}

/** Read-only client: talks straight to the studionet RPC, no wallet needed. */
export function readClient(): Client {
  return createClient({ chain: studionet });
}

const toObj = (v: unknown): Record<string, any> =>
  v instanceof Map ? Object.fromEntries(v as Map<string, unknown>) : (v as any);

function normClaim(raw: unknown): Claim {
  const c = toObj(raw);
  const history = Array.from(c.history ?? []).map((h) => {
    const o = toObj(h);
    return { verdict: o.verdict as Verdict, at: Number(o.at), sources: Number(o.sources) };
  });
  return {
    id: String(c.id),
    author: String(c.author),
    text: String(c.text),
    context: String(c.context ?? ""),
    verdict: (c.verdict ?? "UNCHECKED") as Verdict,
    evidence: Array.from(c.evidence ?? []).map((e) => {
      const o = toObj(e);
      return { url: String(o.url), stance: (o.stance ?? "") as Stance, quote: String(o.quote ?? "") };
    }),
    checked_sources: Number(c.checked_sources ?? 0),
    rationale: String(c.rationale ?? ""),
    checks: Number(c.checks ?? 0),
    attempts: Number(c.attempts ?? 0),
    created_at: Number(c.created_at ?? 0),
    last_checked_at: Number(c.last_checked_at ?? 0),
    // The view has no last_attempt_at; the last recorded check is the best lower bound.
    last_attempt_at: Number(c.last_attempt_at ?? c.last_checked_at ?? 0),
    stale: !!c.stale,
    history,
  };
}

async function read(c: Client, functionName: string, args: any[] = []) {
  return c.readContract({ address: CONTRACT_ADDRESS, functionName, args });
}

/** studionet reads occasionally fail transiently: retry a couple of times. */
async function retry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
  throw last;
}

export const claimCount = (c: Client) => retry(async () => Number(await read(c, "claim_count")));
export const getClaim = (c: Client, id: string) => retry(async () => normClaim(await read(c, "get_claim", [id])));
export const findClaim = (c: Client, text: string, context: string) =>
  retry(async () => String((await read(c, "find_claim", [text.trim(), context.trim()])) ?? ""));

/** All claims, newest first, read in pages of 50. */
export async function listClaims(c: Client): Promise<Claim[]> {
  const n = await claimCount(c);
  const out: Claim[] = [];
  for (let start = 0; start < n; start += 50) {
    const page = await retry(async () => Array.from((await read(c, "list_claims", [start, 50])) as any[]));
    out.push(...page.map(normClaim));
  }
  return out.reverse();
}

/** Seconds until check() is allowed again (0 = now). Mirrors the contract's cooldown. */
export function cooldownLeft(cl: Claim, nowSec = Date.now() / 1000) {
  if (!cl.attempts || !cl.last_attempt_at) return 0;
  return Math.max(0, Math.ceil(cl.last_attempt_at + RECHECK_COOLDOWN - nowSec));
}

// ------------------------------------------------------------------ writes
export interface WriteResult {
  hash: Hex;
  receipt: any;
  ok: boolean; // validators agreed AND execution finished without a contract error
  consensus: string; // e.g. AGREE, MAJORITY_AGREE, TIMEOUT, NO_MAJORITY
  reason: string; // human-readable reason when !ok
}

const AGREED = new Set(["AGREE", "MAJORITY_AGREE"]);

async function write(c: Client, functionName: string, args: any[], onHash?: (h: Hex) => void): Promise<WriteResult> {
  let fees: any;
  try { fees = await c.estimateTransactionFees(); } catch { fees = undefined; } // studionet may not enforce fees
  const hash = (await c.writeContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args,
    value: 0n,
    ...(fees ? { fees: { distribution: fees.distribution, feeValue: fees.feeValue } } : {}),
  })) as Hex;
  onHash?.(hash);
  // check() fetches every source and runs an LLM on each validator: allow several minutes.
  const receipt = await c.waitForTransactionReceipt({
    hash: hash as any,
    status: TransactionStatus.ACCEPTED,
    interval: 5000,
    retries: 150,
  });
  const exec = String((receipt as any)?.txExecutionResultName ?? "");
  const consensus = String((receipt as any)?.result_name ?? "");
  const agreed = !consensus || AGREED.has(consensus);
  const finished = exec === "FINISHED_WITH_RETURN";
  const reason = !agreed
    ? `validators did not reach agreement (${consensus}), so nothing was written — try again`
    : !finished ? "the contract refused it (the explorer shows the reason)" : "";
  return { hash, receipt, ok: agreed && finished, consensus, reason };
}

export const submitClaim = (c: Client, text: string, context: string, sources: string[], onHash?: (h: Hex) => void) =>
  write(c, "submit_claim", [text.trim(), context.trim(), sources.map((s) => s.trim())], onHash);

export const addSource = (c: Client, id: string, url: string, onHash?: (h: Hex) => void) =>
  write(c, "add_source", [id, url.trim()], onHash);

/** The AI step: every validator fetches the sources, grounds the quotes and must agree on the verdict. */
export const checkClaim = (c: Client, id: string, onHash?: (h: Hex) => void) => write(c, "check", [id], onHash);

/** Same validation the contract applies to a source URL. */
export const validUrl = (u: string) => /^https:\/\/\S+$/.test(u.trim()) && u.trim().length <= 500;
