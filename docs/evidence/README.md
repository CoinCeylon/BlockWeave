# Evidence: what was proven on Cardano Preprod, and how to check it yourself

Everything here is public data from **Cardano Preprod** (a test network). Nothing needs a key: the checks below read the chain, or ask the chain's evaluator a question, and never sign or submit.

Deployment: policy id `78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c73`, script address `addr_test1wpu0dhwdlztwga76wyxdkahcaanqpj9jhp4y0455hk3ecuck8pzra` (`deployments/preprod-dev.json`). The contract is Aiken `lot_tracker`, Plutus V3, unchanged throughout.

## 1. A lot that went through the whole journey

Lot `33883bd148945d80b46c57c3c7e31f9bad9ca4193eee13c51d8addc433157c80`. Five transactions, each signed by a different registered role key and each accepted by the validator:

| Step | Role | Transaction |
|---|---|---|
| Harvested (mint) | Estate | [`cced36a2…9331`](https://preprod.cardanoscan.io/transaction/cced36a2a42332eb6ffd6b5d40b288d196279e1c17f37abd7a39af97bf069331) |
| Processed | Factory | [`3f5dae5a…1220`](https://preprod.cardanoscan.io/transaction/3f5dae5a2ed53040ff49a0504ac3513151a60a3c390ca24e4e652ed568731220) |
| Brokered | Broker | [`78b5cdcb…4633`](https://preprod.cardanoscan.io/transaction/78b5cdcbd67f6e190bc770b8aa900a0d6fb9c8e1308552b2e46ed582d4c54633) |
| Sold | Auctioneer | [`d377eb03…716f`](https://preprod.cardanoscan.io/transaction/d377eb0302a588e21ce8b7551c3bed4b61d7b438f0f79744daa5b46b56de716f) |
| Exported | Exporter | [`a882a0c3…ad7b`](https://preprod.cardanoscan.io/transaction/a882a0c302f5449fc16fc448e29c265dcd1c720af13c694550b69abe1057ad7b) |

**Caveat about Sold.** Its sale (buyer-7, LKR 1450, auction id `auction-1`) was typed by hand: the Midnight auction was not connected. This transaction predates the `demo-manual:` label (D8), so the chain itself does not mark it. Sales recorded since D8 carry `demo-manual:` in the auction id.

Re-checked read-only against the live chain on **3 Dec 2026**: `npm run cardano:verify -- --lot 33883bd1…7c80` printed `VERIFIED` with every per-step check PASS (scripts validated, each step spends the previous state, one stage forward with origin unchanged, held by the registered key for that role, the NFT is in exactly one script UTxO and it is the last transaction's output). `npm run cardano:lots` listed 5 lots on this deployment (4 Harvested, 1 Exported), all with a history that checks out.

## 2. The contract refuses wrong transactions (evaluation only)

`npm run cardano:negative` builds wrong checkpoints and asks the real chain's script evaluator whether the validator would accept them. It contains **no signing or submission code**, so nothing is sent and no collateral is at risk.

| File | Lot stage | Result |
|---|---|---|
| `d5-negative-harvested-299b51f6d821.json` | Harvested | A valid control checkpoint is accepted; every tampered one is refused by the validator. The cases, by group: wrong role (each of the other four roles signing the factory's step; a datum naming the factory while the estate signs), wrong order (skip a stage; no movement), origin edits (region, grade, weight, harvest date, estate, lot name), a sale sneaked in before Sold, output shape (no NFT in the continuing output; NFT sent to a wallet or to a different script; no continuing output; two outputs at the script; no inline datum), and two lots spent in one transaction |
| `d5-negative-exported-33883bd14894.json` | Exported | The final stage cannot be moved: the exporter cannot export it again and the estate cannot reopen it; both are refused |

**How to read a refusal.** The validator has no traces, so a refusal is the generic `EvaluationFailure: { ScriptFailures: {} }`. What shows *which rule* was broken is the **control**: the same transaction with exactly one thing changed is accepted. A refusal only counts when the control passed and the failure is a genuine script failure, not a malformed request. The Exported lot has no control (nothing can validly follow the last stage), so there the evidence is "every attempt is refused", not "this one rule".

**Limits.** On chain this is proven at Harvested and Exported only. Processed, Brokered and Sold are proven offline against the same compiled validator (see the test report) and can be repeated on chain by advancing a lot and re-running the command. Lots used: `299b51f6…21ab` (mint tx `4dbd07b0…6821`) and `87c70e19…910c` (mint tx `8b75734a…5c5b`).

## 3. The app reads the chain the way the UI sees it

| File | What it is |
|---|---|
| `d6-lot-33883bd14894.json` | The exact JSON the UI gets for the full-journey lot: five history rows, roles in order |
| `d6-lots-preprod.json` | The list of every lot on the deployment as the UI sees it |

## 4. Real Lace run on `preprod-demo`: two lots, Midnight auction to export (12 Dec 2026)

Deployment: policy id `bddd616769d180e58c8503c230f5378f36f9149878e91eb3f0dcea19`, script address `addr_test1wz7a6ct8d8gcpevvs5puyv84x78nd7g5npuwj84n7rww5xg6x7yf7` (`deployments/preprod-demo.json`).

Sold and Exported were signed in **real Lace** (Chrome, on Gana's laptop) by Kavishan, using Gana's two registered accounts (Auction house, Exporter) while Gana was ill. The recovery phrase never left that laptop. The app and the Midnight bidder service ran on Kavishan's laptop, reached through a local port forward. `cardano:verify` printed `VERIFIED` for both lots, 5 steps each (12 Dec 2026).

Both lots were sold to **Bidder B (demo)** at **LKR 1,450/kg** (reserve 1,200). The losing bids (1,300 and 1,380) appear nowhere on chain.

| Lot | Midnight auction id (Preview) | Sold | Exported |
|---|---|---|---|
| `88407440a44a5719548df509c7e260206429dbd07264029187eb84ef5a6c6bcd` (spare) | [`565fa8f96b3657eb832d45b48282281341b26441bb3729c66183c769bba0415e`](../../contracts/midnight/cli/deployments/565fa8f96b3657eb832d45b48282281341b26441bb3729c66183c769bba0415e.json) | [`84064ae7…5d2b`](https://preprod.cardanoscan.io/transaction/84064ae7f0aca46e5af1b6897aceeb6cafafc6e84ecdbdb825d75166ad305d2b) | [`e45a6ac9…4de1`](https://preprod.cardanoscan.io/transaction/e45a6ac9aa15dc38dc21ad8af5d1df099d696e9c86187d2689b13c6084a24de1) |
| `3dae168260333e838cfd19a8442a84a6b469f9fe153ce5a8498de3eac96003ea` (rehearsal) | [`348fb788bc54b4c8f49f744c83ee113242f51bf62adce1bef746a611bccbef45`](../../contracts/midnight/cli/deployments/348fb788bc54b4c8f49f744c83ee113242f51bf62adce1bef746a611bccbef45.json) | [`7c0b9c4a…234e`](https://preprod.cardanoscan.io/transaction/7c0b9c4ad5701cb2ccf9b794bf288b3e5cb6d12d8dd6740e4b131497940f234e) | [`a850729f…dcb5`](https://preprod.cardanoscan.io/transaction/a850729f782841b04ad58a1fdbd668d5986eb9a476c6eb47f6e58b3e3252dcb5) |

To check a lot yourself, set `TEATRAIL_DEPLOYMENT=preprod-demo` and run `npm run cardano:verify -- --lot <64-hex lot name>` as below.

## Reproduce

From `app/` (Node 22+, a Preprod `BLOCKFROST_PROJECT_ID` in `app/.env.local`):

```bash
npm run cardano:lots                                        # read-only list of every lot
npm run cardano:verify -- --lot <64-hex lot name>           # read-only: current state + the whole journey, every tx checked
npm run cardano:negative -- --lot <64-hex lot name>         # evaluation only; add --second-lot <name2> for the two-inputs case
npm run cardano:report                                      # offline: rebuilds docs/CARDANO-TEST-REPORT.md from real runs
```

`cardano:lots -- --lot <name> --write` and `cardano:negative` write new evidence files into this folder; the test report lists each file's SHA-256 prefix so a later edit shows.

## What is not evidence yet

- Aiken: the 12 contract checks pass (Aiken v1.1.24+bacbeb3, run in WSL on 3 Dec 2026) and a rebuilt blueprint is byte-identical to the committed `plutus.json`. These are contract unit tests, not on-chain evidence.
