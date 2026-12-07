# Recorded studionet run

Run on 2026-12-07 with `scripts/e2e.ts` (same `src/ledger.ts` calls as the UI), from a throwaway studionet account. Contract `0xDc80FD03feB2eC9D090a5D021BDf3518C02ebC55`.

| Step | Consensus | Tx |
|---|---|---|
| `submit_A` | MAJORITY_AGREE | [0x557737d5…](https://explorer-studio.genlayer.com/tx/0x557737d5745b215fabbf1ecd0920937ada5ffe2dede5c37fe2cfad15efe7910a) |
| `check_A` | NO_MAJORITY | [0xc1cced1a…](https://explorer-studio.genlayer.com/tx/0xc1cced1a3251927737d8585d7c3604cc524f3693cd0bc2789d8ce7244d7524d5) |
| `submit_B` | MAJORITY_AGREE | [0x38ab9edc…](https://explorer-studio.genlayer.com/tx/0x38ab9edc1b5147eb6db7827dfd58535debef9c01e18a13dfcef441012ce89095) |
| `check_B` | MAJORITY_AGREE | [0x752f9f91…](https://explorer-studio.genlayer.com/tx/0x752f9f91e0c7000e636f22efdb4e20194ac30fdcf676c73fc0176d036a446182) |
| `add_source_B` | MAJORITY_AGREE | [0x708deb4b…](https://explorer-studio.genlayer.com/tx/0x708deb4b68f76d6b40af8eeb557ce66a77bb4bb3f3caddfc64f2234b12fc767d) |
| `recheck_B` | MAJORITY_AGREE | [0x4f449be7…](https://explorer-studio.genlayer.com/tx/0x4f449be75d18f8c52aab0fcb20ea1f23820973efafa7547b1be9da2a3188d518) |

Notes:
- `check_A` (Rust 1.0 blog post) did not reach consensus twice (TIMEOUT, then NO_MAJORITY), so nothing was recorded and the claim stays UNCHECKED. The app reports this as "validators did not reach agreement — nothing was written" instead of a false success.
- Claim B was registered with an off-topic source (rust-lang.org), checked → **UNVERIFIABLE**; then the real python.org release page was attached with `add_source`, which marked the verdict stale.
- After the 10-minute cooldown claim B was re-checked → **TRUE**, grounded on the python.org quote “Release date: Oct. 24, 2022”. Its verdict history now reads UNVERIFIABLE (1 source) → TRUE (2 sources).
