<p align="center"><img src="public/logo.png" width="96" alt="FactLedger logo" /></p>

# FactLedger App

**Live:** https://kashyapjii.github.io/factledger-app/ · **Contract:** [`0xDc80FD03…ebC55`](https://explorer-studio.genlayer.com/address/0xDc80FD03feB2eC9D090a5D021BDf3518C02ebC55) on GenLayer studionet · **Contract source:** [kashyapjii/genlayer-fact-ledger](https://github.com/kashyapjii/genlayer-fact-ledger)

A web app for a public ledger of fact checks. Anyone can register a factual claim with 1–4 public sources and ask GenLayer to check it. Every validator fetches the sources itself, an LLM gives each source a stance **with a verbatim quote**, plain code throws away any quote that is not really in the page, and the verdict is written on-chain only when the validators **agree**. The app shows every verdict next to the exact quotes that justify it.

## What you can do

| | |
|---|---|
| **Browse** | All claims on the contract, newest first, with live stats, verdict filters (TRUE / FALSE / DISPUTED / UNVERIFIABLE / UNCHECKED) and full-text search over claims, sources and quotes. No wallet needed. |
| **Read the evidence** | Per source: its stance (supports, refutes, doesn't settle it, quote not found in page, unreachable, excluded for injection text) and the grounded quote, with a "see in source" link that opens the page with the quote highlighted (text fragment). Plus the validators' consensus rationale. |
| **Register a claim** | Claim (15–400 chars), optional scope ("as of 2026"), 1–4 https sources. The app checks for an existing identical claim first (`find_claim`) and can start the fact-check right after registering. |
| **Run / re-run the check** | `check()` with live progress: tx hash, then the outcome. If validators don't reach agreement (TIMEOUT / NO_MAJORITY) the app says so plainly; nothing is written. A 10-minute re-check cooldown is shown as a countdown. |
| **Add counter-evidence** | `add_source()` on any claim with a free slot. The stored verdict is flagged *stale* until it is re-checked. |
| **Verdict history** | Every recorded verdict with its time and number of sources, plus how many attempts were inconclusive. |

## Wallets

- **Browser wallet** (MetaMask or any injected EIP-1193 wallet): the app adds/switches to the GenLayer studionet network and the visitor signs every write.
- **Studio account**: a throwaway studionet key generated in the browser (kept in `localStorage`), auto-funded with test GEN through studionet's faucet RPC. Lets anyone try the full flow without installing anything.

Reads go straight to the studionet RPC and need no wallet. Test network only — no real money.

## How the verdict is reached (contract side)

1. Each validator fetches every source with `gl.nondet.web.render`; pages carrying prompt-injection text are excluded.
2. The LLM returns, per source, SUPPORTS / REFUTES / NOT_ADDRESSED and an exact quote.
3. Deterministic code checks each quote really occurs in the page; if not, the stance becomes UNGROUNDED.
4. The verdict follows from the grounded stances: only supports → TRUE, only refutes → FALSE, both → DISPUTED, none → UNVERIFIABLE, nothing readable → INCONCLUSIVE (not recorded).
5. In `gl.vm.run_nondet_unsafe` the validators accept the leader only with the same verdict, no source flipped between supports/refutes, and every leader quote present in their own copy of the page.

## Run it locally

```bash
npm ci
npm run dev        # http://localhost:5173
npm run build      # static site in dist/
```

Scripted run of the same code paths the UI uses (register → check → add source → re-check):

```bash
KEY_FILE=path/to/throwaway.key STEP=register npm run e2e   # then, after the 10-min cooldown:
KEY_FILE=path/to/throwaway.key STEP=recheck  npm run e2e
```

See [`docs/studionet-run.md`](docs/studionet-run.md) for the transactions from the recorded run.

## Stack

Vite + TypeScript, [`genlayer-js`](https://github.com/genlayerlabs/genlayer-js) for reads, writes and receipts, no framework. Deployed to GitHub Pages by `.github/workflows/pages.yml` on every push to `main`.

| File | Purpose |
|---|---|
| `src/ledger.ts` | Typed wrapper around the FactLedger contract (reads, writes, consensus-aware results), shared by the UI and the e2e script |
| `src/main.ts` | UI: wallet, claim list, evidence, register form, check / add-source actions |
| `scripts/e2e.ts` | Scripted studionet run through `src/ledger.ts` |

MIT licensed.
