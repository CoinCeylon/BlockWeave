# Cardano backend: living checklist (Gana / Person A)

Last updated: 2 Dec 2026. Baseline commit: `483c638`. Network: **Cardano Preprod only**.
Specs: `TeaTrail-System-and-Cardano-Development-Guide.md` (guide), `TeaTrail-Checkpoint-Data-and-Signing-Specification.md` (field spec; Project doc, to be copied to `docs/CHECKPOINT-DATA-SPEC.md`).
Update the status column in the same PR that completes a task.

## Status

| ID | Task | Status | Evidence / next action |
|---|---|---|---|
| D1 | Audit contract + reproduce baseline | DONE | `aiken check`: 12 checks pass (11 baseline + 1 added). Blueprint rebuilt = committed (compiledCode identical). Aiken v1.1.24+bacbeb3, stdlib v3.0.0, Plutus V3 |
| D2 | Role registry + script config | DONE | Mesh derivation verified against `aiken blueprint apply/hash/address`. `deployments/preprod-dev.json` derived: policy `78f6ddcd…8c73`, script `addr_test1wpu0dhwd…pzra`. Manifest is re-verified against the blueprint on every mint run |
| D2b | Dev wallet funding utility (faucet rate-limited) | DONE | All five wallets funded and `ok` on Preprod (Estate 9939.82 tADA, others 15 tADA, one UTxO each) |
| D3 | Mint transaction (estate) | DONE | Real Preprod mint `cced36a2a42332eb6ffd6b5d40b288d196279e1c17f37abd7a39af97bf069331`, lot `33883bd148945d80b46c57c3c7e31f9bad9ca4193eee13c51d8addc433157c80`. `cardano:verify` printed VERIFIED (18/18 checks, 26 Nov 2026 run; re-checked read-only on 2 Dec 2026). 167 offline tests |
| D4 | Checkpoint txs (factory, broker, auctioneer, exporter) | DONE | One generic `advance` builder (`advanceTx.ts`) + runner, journal, verifiers. 233 offline tests pass (66 new), whole-project `tsc` clean. The real compiled validator accepts all four stages and refuses 31 tampered checkpoints offline. Read-only real-chain checks pass (lot read from its name, wrong role refused, journey verified). Real Preprod run 2 Dec 2026: factory `3f5dae5a…1220`, broker `78b5cdcb…4633`, auctioneer `d377eb03…716f`, exporter `a882a0c3…ad7b`; `cardano:verify -- --lot` journey VERIFIED (all checks PASS). Blockfrost evaluation of a script spend worked on the real run |
| D5 | Negative proofs (wrong role, wrong order) | DONE; real Preprod proven at Harvested (21 of 21) and Exported (2 of 2); Processed, Brokered and Sold are proven offline only | `cardano:negative` builds wrong checkpoints and asks the chain's evaluator about them: evaluation only, no signing or submission code, no collateral at risk. 245 offline tests (12 new): every case at every stage against the real validator. On Preprod the Exported lot's 2 terminal attempts are refused (`docs/evidence/d5-negative-exported-33883bd14894.json`). On Preprod a fresh Harvested lot (with a second Harvested lot for the double-input case): the control was accepted by the real validator and 21 of 21 tampered checkpoints were refused (`docs/evidence/d5-negative-harvested-299b51f6d821.json`). **Optional:** repeat after each checkpoint to cover Processed, Brokered and Sold on chain (runbook below) |
| D6 | Read state + history via Blockfrost, DTO for Fikry | DONE (offline + real Preprod, read only) | `src/lib/cardano/lotView.ts`: `getChainLot` / `listChainLots` return the exact `LotWithHistory` the mock returns, plus a `chain` block (`historyOk`, `problems`, current UTxO). `npm run cardano:lots` runs it against Preprod. 24 offline tests (incl. every way the history can be wrong). On Preprod: 5 lots listed; the Exported lot reads back as 5 history rows, `historyOk: true` (`docs/evidence/d6-lot-33883bd14894.json`, list in `d6-lots-preprod.json`). Field mapping and caveats: "D6: the DTO" below |
| D7 | `app/src/lib/data/cardano.ts` behind `TeaTrailSource` | D7a DONE (read only, real Preprod, checked in the browser). D7b BUILT and verified offline and on real Preprod up to the wallet signature. D7b DONE with real Lace on 12 Dec 2026 (Sold and Exported on `preprod-demo`) | `NEXT_PUBLIC_DATA_SOURCE=chain` shows the real Preprod lots through server routes (`/api/cardano/{config,lots,lots/[name]}`); the Blockfrost key stays on the server. D7b: the server builds the unsigned tx, the wallet signs, the server submits (`/api/cardano/tx/{prepare,submit,status/[hash]}`, `/api/cardano/wallet`). 309 offline tests (25 new): real builders + real validator + a throwaway wallet signing the way CIP-30 does. On Preprod (no signing): mint and checkpoint transactions were built and accepted by Blockfrost's evaluator; a wrong role and a forged submit were refused. **Real Lace run, 12 Dec 2026:** Kavishan signed Sold and Exported in Lace (Chrome, Gana's laptop) with Gana's two registered accounts, on lots `88407440` (Sold `84064ae7…5d2b`, Exported `e45a6ac9…4de1`) and `3DAE1682` (Sold `7c0b9c4a…234e`, Exported `a850729f…dcb5`), each sold by a live Midnight auction (Bidder B, LKR 1,450/kg). `cardano:verify` VERIFIED, 5 steps each. Full ids: `docs/evidence/README.md` section 4 |
| D8 | Sale handoff (Midnight result -> Sold) | Cardano side DONE (handoff layer + labelled demo-manual fallback); the real Midnight result is NOT connected (needs Person B's module) | `saleHandoff.ts`, the `demo-manual:` label on chain, a server-side verifier seam, an auction-provider seam (`data/auction.ts`), a manual form on the Auction page. 317 offline tests (8 new). Details: "D8" below |
| D9 | Schema v2 (`TeaTrail-Full-Schema.md`, MVP profile) | MERGED to `main` as an additive server and CLI path (the team demo stays on v1; no v2 screens). History: written on branch `a/schema-v2`: MVP scope written for sign-off (`docs/SCHEMA-V2-MVP.md`), datum-size benchmark done (`npm run cardano:bench-v2`). v2 CONTRACT WRITTEN (`contracts/cardano/lib/teatrail/*.ak`, `validators/lot_tracker.ak`; blueprint `plutus.v2.json`, `plutus.json` still v1): 109 Aiken checks pass (101 rule and journey checks plus 8 parity checks), and a mutation sweep over every single-line rule (106 variants) shows each rule is caught by a test (2 redundant rules removed). Execution cost per checkpoint about 0.73 M memory / 249 M CPU (about 5% / 2.5% of the per-transaction limits); compiled script 5,993 bytes (v1: 2,361). TypeScript v2 codec DONE (`app/src/lib/cardano/v2/`, 35 tests, decodes Aiken own CBOR of 7 fixtures and re-encodes it byte for byte). v2 transaction builders DONE (`v2/mintTx.ts`, `v2/advanceTx.ts`, `v2/rules.ts`, 14 tests): real built transactions 7.0 to 7.5 KB, fees 0.49 to 0.53 ADA; the TypeScript rule mirror agrees with the real validator on 357 mutated datums (0 disagreements). v2 digests DONE (`v2/canonical.ts`, `envelope.ts`, `payloadStore*.ts`: RFC 8785 canonical JSON, checkpoint envelope, SHA-256 digests, content-addressed store, payload verification against the datum; identical in Node and the browser; 29 tests plus an end-to-end journey with real digests). v2 server routes DONE (`v2/apiV2.ts`, `v2/chainTx.ts`, `v2/lotView.ts`, `v2/serverV2.ts`, 8 routes, `deployments/preprod-v2-dev.json`, 23 tests; a v2 mint prepared on real Preprod was accepted by Blockfrost's evaluator, nothing submitted). Preprod PROOF COMMANDS written (`cardano:mint-v2`, `cardano:advance-v2`, `cardano:verify-v2`, `cardano:negative-v2`; see `docs/SCHEMA-V2-MVP.md` section 11): store-before-sign, journal-before-submit, typed `go`, recovery; negative proofs are evaluation only and fail loudly if the evaluator lies. REAL PREPROD: v2 lot minted (tx `9e93b5f9…`) and verified end to end by `verify-v2` (history and public record all PASS); negative proof at Harvested PROVEN (control accepted, 64 of 64 defects refused, 0 wrong; evidence in `docs/evidence/d9-negative-v2-harvested-*.json`); the full journey then ran on Preprod (Harvested to Exported, 5 transactions, all confirmed) and `verify-v2` passes every line (history and all 5 public records); negative proof at Exported PROVEN (3 of 3 refused). MIDNIGHT SALES ON v2 wired (`v2/saleVerifierV2.ts` reuses Person B's verifier; 8 tests; see `docs/SCHEMA-V2-MVP.md` section 12; three questions for Person B listed there, not verified against a real Midnight auction). NOT done: negative proofs on Preprod at Processed, Brokered and Sold (covered offline and at Harvested; needs another lot run step by step), the v2 forms and wallet screens; the production payload store is still an open team decision. Field table still needs team sign-off | Datum is small (typical 264 to 840 bytes; worst case 3.5 KB, about 21% of one transaction). Not yet measured: total built-transaction size and fee (need the v2 builders). Aiken: the official v1.1.24 Windows build downloaded fine (SHA-256 matched) but Windows Application Control blocks it from running, so the Linux build (SHA-256 matched) runs inside WSL Ubuntu-24.04: `aiken check` 12 checks, 0 errors, and a rebuilt blueprint is byte-identical to the committed one. Run it from `app/` with `AIKEN_WSL_BIN` set (see `cardano:report`). Needs team sign-off on the field table before contract work. See conflict A |
| D10 | README, test report, evidence log | DONE | Root and Cardano READMEs updated with honest status and limits. `npm run cardano:report` regenerates `docs/CARDANO-TEST-REPORT.md` from a real run (317 offline tests, `tsc`, Aiken test count, evidence file hashes), so no number is typed by hand. `docs/evidence/README.md` explains each evidence file, how to read a refusal, and how to reproduce. The full-journey lot and the 5-lot list were re-checked read-only against the live chain on 3 Dec 2026 (VERIFIED). The 12 Aiken checks were re-run on 3 Dec 2026 in WSL (Aiken v1.1.24+bacbeb3): 0 errors, and a rebuilt blueprint is byte-identical to the committed `plutus.json` |
| D11 | Demo deployment `preprod-demo` (hybrid) with 5 lots at Brokered | DONE (10 Dec 2026) | `deployments/preprod-demo.json` on `main` (policy `bddd6167…ea19`). Five lots minted and moved to Brokered with `cardano:demo-lots`; `cardano:lots` shows all five Brokered, history OK. CLIs follow `TEATRAIL_DEPLOYMENT`; `cardano:check-address` checks the Lace accounts. Browser check: reads, wallet recognition and the mint request through the real server (the test wallet declined to sign). NOT done: Sold and Exported signed from real Lace |

## What exists today

Done and working: Aiken `lot_tracker` (mint + spend + else), 12 tests, committed blueprint; Next.js UI on mock data
behind `TeaTrailSource`; mock enforces the same rules as the contract (`rules.ts`).
Added so far: `app/src/lib/cardano/{lotName,script,funding,codecs,mintTx,utxoPrep,advanceTx,tamperTx}.ts`, `app/scripts/cardano/*`
(strict Blockfrost client, funding, prepare, mint, advance, negative, verify, journals), `app/tests/cardano/*` (309 tests), `lotView.ts` (D6), `chainApi.ts`, `serverConfig.ts`, `app/src/app/api/cardano/*`, `data/cardano.ts` (D7a), `chainTx.ts`, `chainWrite.ts`, `browserWallet.ts`, `useWallet.tsx`, `txProgress.ts` (D7b),
Aiken test `lot_name_matches_offchain_fixture`, `.secrets/` in `.gitignore`.
Missing: a real Lace run of Sold and Exported on `preprod-demo` (D7b/D11), a live Midnight result behind the Sold handoff (D8, Person B), v2 screens (D9, not needed for the demo).

## D3: how the mint works (and why it is safe to re-run)

- **Reuse:** contract unchanged (datum schema untouched), `deriveScript` + registry, `deployments/preprod-dev.json`, `lotNameFromSeed`, strict Blockfrost client.
- **Datum:** `codecs.ts` encodes/decodes `LotDatum` exactly as `types.ak` (Constr 0, 10 fields; stage = Constr 0..4; `Option<Sale>` = Constr 0/1). Encoded as CBOR and passed to the builder as CBOR, so the on-chain bytes are ours. Off-chain limits (contract does not enforce): region/grade <= 64 bytes, note <= 256 bytes, weight 1..1,000,000 kg, harvest date 2000..2100 (ms).
- **Single-UTxO wallets:** `cardano:prepare` self-sends a 5 tADA pure-ADA collateral UTxO; the large change UTxO is the seed. Collateral must be 5..10 tADA, pure ADA, and is never spent unless the script fails.
- **Transaction:** seed spent, one NFT minted (name = blake2b-256 of the seed output reference), one output at the script address with the inline datum, estate key as required signer, TTL 2 h, fee cap 1 tADA. Evaluated by the chain's evaluator with the **live** protocol parameters and **live** Plutus cost models (strict: missing data aborts).
- **Defence in depth:** the serialised tx is re-read before signing (inputs, single mint entry, NFT output address/datum/ADA, no extra payees, signers, collateral, fee, TTL, script data hash).
- **Recovery:** the signed tx is written to `.secrets/mint-journal.json` *before* submit. Re-sending identical bytes is idempotent. A new mint is refused while an earlier one is neither confirmed nor past its TTL. Past the TTL a tx can never confirm, so it is marked abandoned and the seed is free again. Nothing resubmits automatically; `--recover --resubmit` is explicit.
- **Verification (`cardano:verify`):** asset exists under our policy, supply 1, minted once, held by exactly one UTxO at the script with a decodable inline datum, `lot_name` matches the NFT, estate registered, NFT name = hash of a spent (non-collateral) input, minting output at the script with a valid Harvested datum, tx in a block with valid scripts, asset history starts with the mint.

## D4: how a checkpoint works (and why it is safe to re-run)

- **Reuse, nothing changed:** same contract and datum schema, registry, deployment manifest, strict Blockfrost client, journal and recovery pattern, offline Scalus harness. `classify()` in `mintRunner.ts` was only widened to accept any entry with a tx hash and TTL.
- **One generic builder** (`buildAdvanceTx`): spends the lot's script UTxO with `SpendAction::Advance` (`Constr 0 []`), creates exactly one continuing output at the same script address holding the same NFT with the next-stage inline datum. Origin fields untouched, stage one step forward, `holder` = the signing role's key hash, `Sold` requires `sale = Some(winner, priceLkr > 0, auctionId)`, the sale is carried unchanged into `Exported`. The continuing output carries `max(input ADA, min-ADA for the new datum)`.
- **Signers:** Processed=factory, Brokered=broker, Sold=auctioneer, Exported=exporter (the estate never signs a checkpoint). Each uses its **own** separate collateral UTxO (5..10 tADA, pure ADA, never spent unless the script fails). The wrong `--role` for the lot's current stage is refused before anything is built.
- **State comes from the chain:** `cardano:advance --lot <name>` reads the lot with `addressUtxosWithAsset` at the script address and decodes the inline datum (`lotState.ts`). Zero or several holders, a missing/foreign datum or a name mismatch is an error, never a guess.
- **Strict parameters:** protocol parameters and Plutus cost models are fetched by the strict client (never Mesh's silent default). `txIn(..., scriptSize = 0)`, TTL 2 h, fee cap 1 tADA.
- **Defence in depth** (`assertAdvanceTxSafe`, re-reads the *serialised* tx): exactly one script input, only offered wallet inputs, collateral declared and not spent, no mint/burn/certs/withdrawals/reference inputs, exactly one output at the script holding only the NFT with exactly the intended inline datum (and a TypeScript mirror of `rules.valid_transition` re-run on that decoded datum), every other output pays the signing role only and carries no tokens, exactly one redeemer = `Advance`, required signers = the role key only, fee cap, TTL, script data hash.
- **Journal + recovery** (`.secrets/advance-journal.json`, git-ignored, public data only): the signed tx is journaled *before* submit. A new checkpoint for a lot is refused while an earlier one for that lot is neither confirmed nor past its TTL (other lots are not blocked). Past the TTL the tx can never confirm, so it is marked abandoned. A 4xx from the node marks it abandoned (nothing changed on chain). Nothing resubmits automatically; `--recover` inspects, `--recover --resubmit` re-sends the stored bytes. Run one checkpoint at a time per role wallet (two pending txs from the same wallet could pick the same fee UTxO; the node would reject the second, which is harmless).
- **Sold is `demo-manual`:** `--winner --price --auction-id` are typed by hand until the Midnight handoff exists (D8). Since D8 the auction id is stored on chain as `demo-manual:<id>` (the datum schema is unchanged; the label rides in the free-text `auction_id`), and the journal still records `saleSource: "demo-manual"`. The one Sold checkpoint recorded before D8 (lot `33883bd1…`, auction id `auction-1`) was typed by hand too but carries no label.
- **Verification:** `verifyAdvance` (after each tx: in a block with valid scripts, spent the expected lot UTxO, one script input, collateral declared and unspent, one NFT output at the script with exactly the NFT, datum equals what we submitted, one stage forward, holder is the registered role key, the spent UTxO carried the previous datum, supply still 1 and never re-minted, tx in the asset history after the mint, NFT in one UTxO). `cardano:verify -- --lot <name>` now also prints and checks the whole journey: every tx that touched the NFT, oldest first, each a valid one-stage step by the registered role.
- **Tests (offline, the real compiled validator via Scalus):** all four stages accepted (hand-built controls too); 31 tampered checkpoints refused by the validator itself, each a genuine Plutus failure and each with an untampered control: wrong role (5), skipped stage (2), no movement (1), going backwards (2), editing region/grade/weight/harvest date/estate/lot name (6), Sold without a sale / zero price / negative price, a sale sneaked in early, rewritten or erased at Exported (6), Exported is terminal (2), NFT dropped / moved to a wallet / sent to another script address / no continuing output / two continuing outputs / no inline datum (6), two script inputs. The compiled validator has no trace strings, so a refusal reads "Error evaluated" and the *reason* is established by the controls (same tx, one knob changed). Runner tests (fake ledger driven by the real signed bytes): full journey, dry-run, declined, wrong role, unprepared wallet, crash after signing, pending refusal, recover/resubmit, TTL expiry, node rejection, losing a race on a stale lot UTxO, verifiers failing on wrong expectations and on a history that skips a stage.
- **Was not provable offline (now proven on Preprod, 2 Dec 2026):** Blockfrost's own evaluator on a script *spend* with an inline-datum input has only been exercised against the mint so far. The first real `--dry-run` for the factory is the check; nothing is signed by it.

## D5: how the negative proofs work

- **Evaluation only.** `tamperTx.ts` builds a deliberately wrong checkpoint and hands it to an evaluator (Blockfrost/Ogmios on chain, Scalus offline). It returns a verdict and drops the bytes; `tamperTx.ts` and `negative.ts` contain no signing, submission or mnemonic code (a test enforces that). A failed Plutus script during *evaluation* costs nothing, unlike a submitted tx that fails phase 2 and burns collateral.
- **One defect per case, plus a control.** Each tampered tx differs from the valid checkpoint by a single knob, and every non-terminal stage has an untampered control that must be ACCEPTED. A refusal only counts when the control passes and the refusal is a genuine script failure: missing inputs, bad addresses, unreadable responses and network errors are classed *inconclusive*, never evidence.
- **Cases (per stage, where they apply):** wrong role signs and holds (each other registered role, including the estate), right datum but wrong signer; skipped stage, no movement, going backwards; editing region / grade / weight / harvest date / estate / lot name; Sold with no sale / zero / negative price, a sale sneaked in early, a sale rewritten or erased at Exported; NFT dropped, NFT to a wallet, NFT to another script address, no continuing output, two continuing outputs, no inline datum; two script inputs (needs a second lot in the same stage, `--second-lot`); on an Exported lot the terminal rule (re-export, reopen). A case whose signer wallet is not prepared is skipped and reported, never run with a stand-in.
- **Real chain output format.** Blockfrost's evaluator reports a refused script as `EvaluationFailure: { ScriptFailures: {} }` (Ogmios v5); the map is empty, so it identifies the failure class but not the rule. The rule is established by the control: same transaction, one knob changed. On a terminal lot there is no control (nothing can follow Exported), so that proof rests on the contract (`next_stage(Exported) = None`) plus the offline matrix.
- **Stale UTxO** is a ledger-level refusal (the node answers BadInputs, nothing executes), so it is covered by the runner test and the journal logic, not by `cardano:negative`.
- **Mint-side negatives** (stranger mints, wrong stage, second asset, ...) stay as the 12 offline tests in `mintTx.test.ts`; they are not repeated on chain.
- **Evidence files** go to `docs/evidence/d5-negative-<stage>-<lot12>.json` (public data only: policy, script address, lot, per-case verdict).

## D6: the DTO (what the UI gets from Cardano)

`lotView.ts` is read only (no wallet, signing or submission; a test enforces it). It needs four reads (`addressUtxos`, `addressUtxosWithAsset`, `assetTransactions`, `txUtxos`), which the strict Blockfrost client provides, and never Mesh's `fetchAddressUTxOs` (it swallows errors).

- **Shape.** `ChainLot = LotWithHistory & { chain }`: assignable to the shared type, so `LotWithHistory` consumers need no change. `chain` is extra: `{ assetUnit, policyId, scriptAddress, utxo, historyOk, problems, checkpointCount }`. The shared `types.ts` is untouched.
- **Current state** is the one UTxO at the script address holding the lot's NFT; its inline datum is the state. **History** is every transaction that touched the NFT, oldest first; each transaction's NFT output datum is one `Checkpoint` (the first row is the mint, stage Harvested, like the mock).
- **Field mapping.** `lotName` = 64-hex asset name. `estate`, `holder`, `Checkpoint.by` = **key hashes** (the mock uses party ids; see conflict B). `estateName`, `byName` = a display name that is NOT on chain: the registered role label ("Estate", "Factory", "Broker", "Auction house", "Exporter"), an optional `names` map keyed by key hash, or "Unregistered key 9f9f9f9f…". `Checkpoint.at` = block time in ms (Blockfrost gives seconds). `Checkpoint.note` = the datum note written by that checkpoint. `sale` is on the lot, not on a checkpoint; its winner is the demo-manual string typed at the Sold step.
- **Integrity, never hidden.** The history is walked: first row a fresh Harvested lot held by the registered estate, each next transaction spends the previous output, moves one stage forward, leaves the origin fields alone and is held by the registered key for that stage; the last output must be the NFT's current UTxO with the same datum. Any failure goes in `chain.problems` and sets `historyOk: false`; the lot is still returned so the UI can warn. `historyOk` is never true by default.
- **Throws vs null.** Unknown lot: `null`. A lot that existed but whose present state cannot be read (NFT left the script, held twice, no or undecodable datum, datum for another lot): `ChainViewError`. Network, rate-limit and bad-key errors propagate; they never become "no lots". In the list, an unreadable UTxO is reported in `rejected` with the reason.
- **Not checked here** (use `cardano:verify`): the mint's uniqueness proof and that each transaction's scripts validated.
- **For D7.** Listing costs one history walk per lot (about 2 requests per row plus 1), fine for a demo; a server route should cache it. Blockfrost can lag a few seconds behind a confirmed tx (a lot just minted may not list yet). `StrictBlockfrost` now lives in `src/lib/cardano/blockfrost.ts` (the scripts re-export it).

## D7a: chain mode in the UI (read only)

- **Switch.** `NEXT_PUBLIC_DATA_SOURCE=chain` in `app/.env.local` (default `mock`; mock mode is unchanged). Restart `next dev` after changing it, the value is inlined at build time.
- **Server routes** (uncached by Next; a 10 s in-memory cache with in-flight de-duplication sits inside `chainApi.ts`; failures and "not found" are never cached): `GET /api/cardano/config` (network, policy id, script address, registered parties, `writable`, `writeError`), `GET /api/cardano/lots` (`{ lots, rejected }`), `GET /api/cardano/lots/<64-hex>` (one `ChainLot`; 404 unknown, 400 malformed, 422 unreadable present state, 502 Blockfrost failure, 503 config problem). Error text is redacted and unexpected errors are not echoed. Nothing in a response, page or client bundle contains the project id (checked on the running server: 7 responses and 16 client chunks).
- **Config.** The manifest `deployments/preprod-dev.json` is found by walking up from the working directory (override the name with `TEATRAIL_DEPLOYMENT`); it is validated (Preprod only, hex shapes). `BLOCKFROST_PROJECT_ID` is read from the environment, else `app/.env.local`, else the repo-root `.env.local` (Next itself loads only `app/.env.local`, but the project's key is in the root file, so without this fallback chain mode answers 503). A test checks the manifest agrees with the recomputed deployment (`loadDeployment`).
- **Parties (conflict B, interim).** In chain mode the "Acting as" picker lists the five registered role keys (`id` = payment key hash, `name` = role label). Selecting one only changes what the UI shows; it cannot sign. A wallet provider replaces this in D7b.
- **Behaviour.** Writes (`createLot`, `advanceLot`) throw "Chain mode is read only for now ... use `cardano:mint` / `cardano:advance`" and make no network call; the existing pages show that message. The Midnight calls throw "not connected"; `getAuction` is `null`. A banner under the nav says "Cardano Preprod, read only". The lot page shows a red warning when `chain.historyOk` is false. The home page shows a read error instead of "Loading..." forever, and hides "Reset demo data" (mock only).
- **Checked on the real chain in the browser (2 Dec 2026):** the lot list shows the 5 Preprod lots; `/lot/33883bd1...7c80` shows the five-step journey with the right roles, notes and times; pressing "Mint as Estate" shows the read-only message.
- **Done in D7b:** wallet connect and writes (next section).

## D7b: wallet connect and writes (CIP-30)

- **Flow.** The browser asks the server to build, the wallet signs, the server submits. `POST /api/cardano/tx/prepare` (mint or checkpoint, for the wallet's address) returns an unsigned transaction with its fee, TTL and a plain-language summary. The wallet shows its own approval and returns a witness set (`signTx(tx, partialSign=true)`). `POST /api/cardano/tx/submit` merges the witness and submits. `GET /api/cardano/tx/status/<hash>?ttl=<slot>` says pending, confirmed or expired. `POST /api/cardano/wallet` maps an address to its registered role.
- **Why the server builds (conflict D resolved).** The compiled contract (`contracts/cardano/plutus.json`, outside `app/`), the Blockfrost key and the script evaluator stay on the server; the browser bundle has no Mesh code (a test scans the browser files). The server finds the blueprint next to the deployment manifest and proves it reproduces the manifest's policy id, script address and fingerprints before it builds anything; otherwise `writable` is false and `writeError` says why. A hosted deploy must ship `contracts/cardano/plutus.json` with the server (or copy it into `app/`).
- **Role comes from the wallet.** The address's payment key hash is looked up in the registry. Mint needs the estate key; a checkpoint needs the key of the next stage's role. Anything else is refused with a sentence, e.g. "Moving Harvested -> Processed must be signed by the factory. This wallet is the broker." With a wallet connected the "Acting as" picker locks to the wallet's role; without one you can still look around ("Viewing as").
- **Not an open relay.** `/submit` only accepts a transaction this server prepared (an HMAC bound to the transaction hash, keyed by a server-only secret). It requires exactly one required signer, checks the wallet's witness is that key, checks the transaction id is unchanged after merging, and only then forwards it. A node refusal comes back as the node's own error (422). The transaction is the same one the CLI builds: the real validator already accepted it during evaluation, and `assertMintTxSafe` / `assertAdvanceTxSafe` re-read the serialised bytes.
- **Collateral.** A script transaction needs a separate 5 to 10 tADA pure-ADA UTxO as collateral. If the wallet has none the server says so in words (Lace: Settings, Collateral; or send yourself 5 tADA). The browser flow does not split UTxOs (the CLI `cardano:prepare` does).
- **Progress and recovery.** A panel under the nav shows each phase (building, approve in the wallet with the summary, sending, waiting for the block, reading the lot) with the tx id. A submitted transaction is remembered in the browser (`teatrail-chain-pending`) and watched again after a reload. "Expired" is only reported once the chain tip passed the TTL, i.e. when it can never be included. A slow block says not to repeat the step until it has been checked.
- **Caches.** A submit or a confirmed status drops the server's 10 s read cache, so the list is not stale after your own write.
- **Verified.** Offline (`chainTx.test.ts`, `chainWrite.test.ts`): the whole journey (mint, then each role in turn) through the server API with a throwaway wallet that returns only a witness set, as CIP-30 does; wrong role, wrong key, forged token, bad input, node refusal, id mismatch, declined signature, expiry, slow block, script-refused inclusion, resume after reload. On real Preprod, no signing and no submission: mint and checkpoint transactions for the dev addresses were built and accepted by Blockfrost's evaluator; the wrong role and a forged submit were refused. In the browser (3 Dec 2026): an injected fake wallet (the public estate address, no keys) connected and was recognised as the Estate; the mint built a real 3.2 kB transaction; declining in the wallet showed "You declined to sign in the wallet. Nothing was sent." with nothing submitted and nothing pending. No occurrence of the project id in 22 responses and client chunks.
- **Not verified.** A real Lace run (the in-app browser has no wallet extension). Only a real wallet can show Lace's own collateral prompt, how it displays a Plutus transaction, and whether `getChangeAddress` is the registered address (the connect step says "not a registered role" if it is not).

### Demo deployment from Lace accounts (conflict C, decided: a new deployment)

> **Superseded by the hybrid version below (10 Dec 2026).** Use "Demo deployment, hybrid version": only the auctioneer
> and exporter need Lace accounts. The five-account steps here are kept only as the all-Lace alternative.

The registered keys of `preprod-dev` belong to the dev wallets, so a Lace account cannot sign for them. The demo uses a second manifest derived from five Lace accounts (one per role): the same contract, a different registry, so a new policy id and script address. Today's five lots stay on `preprod-dev` and do not show under the demo.

1. In Lace create five accounts or wallets named Estate, Factory, Broker, Auction house, Exporter. Copy each one's receive address (public).
2. Fund each from the Preprod faucet (the estate needs 20+ tADA, the others 10+). Give each a separate 5 tADA collateral UTxO: Lace Settings, Collateral, or send yourself 5 tADA.
3. Write `roles.json` with the five public addresses: `{ "estate": "addr_test1...", "factory": "...", "broker": "...", "auctioneer": "...", "exporter": "..." }`.
4. `npm run cardano:derive -- --roles roles.json --name preprod-demo` writes `deployments/preprod-demo.json`.
5. Set `TEATRAIL_DEPLOYMENT=preprod-demo` and `NEXT_PUBLIC_DATA_SOURCE=chain` in `app/.env.local`, restart `npm run dev`, press "Connect Lace" and pick the account to act as. To act as another role, switch accounts in Lace and reconnect.

### Demo deployment, hybrid version (10 Dec 2026)

Only the auctioneer and exporter must sign live (Sold and Exported), so only those two need Lace accounts; the estate, factory and broker steps are signed offline by the dev wallets. That cuts the Lace work from 15 signatures to the two roles that need it, and every lot is still registered with five different keys.

1. In Lace create two Preprod accounts, "Auction house" and "Exporter". Fund each with 10+ tADA from the faucet and give each a separate 5 tADA collateral UTxO. Copy each one's public receive address.
2. Check them (read only): `npm run cardano:check-address -- --auctioneer addr_test1... --exporter addr_test1...` must say ALL READY.
3. Derive the deployment: `npm run cardano:derive -- --dev --name preprod-demo --auctioneer addr_test1... --exporter addr_test1...` writes `deployments/preprod-demo.json` (the command refuses a hybrid registry without `--name`, or named `preprod-dev`).
4. `$env:TEATRAIL_DEPLOYMENT = "preprod-demo"`, then `npm run cardano:demo-lots -- --dry-run`, then `npm run cardano:demo-lots`: five lots to Brokered, 15 transactions in total, one typed `go`, and each step is verified on chain before the next. It stops at the first failure, and it can be re-run at any point (it reads the chain, never repeats a step).
5. Post the five 64-hex lot names (public) in the group, and push `deployments/preprod-demo.json`.

The CLIs (`mint`, `advance`, `prepare`, `negative`, `lots`, `verify`) now follow `TEATRAIL_DEPLOYMENT` and refuse to act for a role whose key is not a dev wallet in that deployment.

## D8: the Midnight to Sold handoff

Midnight is not ready (`sealed_auction.compact` is an uncompiled draft, there is no `midnight.ts`), so D8 builds the Cardano side and a labelled fallback, and leaves a seam for Person B.

- **Two sources, always distinguishable on chain.** `midnight`: the winner and price come from a CLOSED Midnight auction AND a server-side verifier confirmed them against the Midnight ledger; stored as reported. `demo-manual`: typed by hand; the auction id is stored as `demo-manual:<id>` (counts toward the 64-byte limit, so the typed reference is at most 52 bytes). No contract or datum change.
- **The server decides, not the client.** `prepareAdvance` (Sold) accepts `saleSource: "midnight"` only if the server was given a `saleVerifier`; today it has none, so a client asking for `midnight` gets "The Midnight auction is not connected to this server" and any other value falls back to the labelled path. A sale can therefore never be written unlabelled and unverified. A verifier that refuses (or cannot reach Midnight) builds nothing; malformed data is refused before the verifier is asked.
- **Checks before Sold** (`saleHandoff.ts`, pure): for a real result `saleFromAuction` requires a CLOSED auction of this lot with a winner and a price, on a Brokered lot, and refuses an id that carries the manual label. Every sale needs a non-empty winner, a positive whole-number price, an id/winner within 64 bytes (counted in bytes) and no control characters; a manual sale also needs a non-empty reference. The validator still enforces role, order and price above zero.
- **UI.** In chain mode without Midnight the Auction page hides "Open auction" and shows a clearly marked demo-manual form for the auctioneer (winner, price, reference), gated on a connected auctioneer wallet; the wallet summary says "DEMO-MANUAL sale: typed by hand, not verified against Midnight". A manual sale shows on the lot page as "Demo sale, entered by hand ... not the result of a sealed-bid auction" (amber), not as an auction result. The CLI labels its sales the same way.
- **Seam for Person B.** `data/auction.ts`: call `setAuctionProvider({ getAuction, openAuction, placeBid, startReveal, lowerThreshold })` with the Midnight module, and give the server a `SaleVerifier` (`ctx.saleVerifier`, see `saleHandoff.ts`) that reads the closed auction from the Midnight ledger. The Auction page then writes the real result with `saleSource: "midnight"`. Until the verifier exists the server refuses that path, by design.
- **Verified.** Offline, against the real validator: a typed sale is written with the label and accepted; "midnight" without a verifier is refused; a verifier's yes is stored unlabelled, its no or an outage builds nothing; every bad-data case; only the auctioneer can sign Sold. In the browser (3 Dec 2026, chain mode, fake key-less wallet as the auctioneer, one lot shown as Brokered for display): the form renders and "Open auction" is hidden; an empty winner is refused with a reason; a filled form reaches the server, which refused it because the real lot is still Harvested; the wallet was never asked to sign. Not verified: a manual sale written on chain through the browser (no real lot is Brokered, and no Lace yet).

## Contract review notes (baseline v1; none block the Preprod milestone)

| # | Finding | Severity | Proposed handling |
|---|---|---|---|
| F1 | Continuing output does not require lovelace >= input lovelace, so a signer could skim ADA above what the ledger already forces | Low | Add check in schema-v2 PR |
| F2 | `note`, `region`, `grade` are unbounded `ByteArray`: datum size, min-ADA and tx limits | Low | Bound in off-chain validation now; on-chain bound in v2 |
| F3 | `Sold` checks `price_lkr > 0` only: no sold quantity, no non-empty `winner`/`auction_id` | Medium for spec V13/V15 | v2 |
| F4 | No rule ties the Sold `winner` to the Exported signer (guide 9.4) | Design | Decide: fixed exporter for demo vs winner mapping |
| F5 | `harvest_date` unchecked vs validity range; `weight_kg` only checked > 0 at mint | Low | Documented limit |
| F6 | Exported output is frozen with its ADA locked forever | By design | Document |
| F7 | `contracts/cardano/aiken.lock` is untracked | Hygiene | Commit it to pin stdlib |
| F8 | Registry is a script parameter: any key change = new script identity, old lots stranded | By design | Freeze config per demo run |

Verified invariants (tests): estate-only mint, mint only at Harvested, exact one-stage-forward moves, role signature,
origin immutable, Sold needs price, Exported frozen. Not covered by tests yet: duplicate/extra mint under the policy,
mint with missing seed input, two script inputs in one tx, missing/extra continuing output, NFT moved away.
These are the C03/C11 tests to add in D5.

## Architectural conflicts / decisions (nothing below is implemented yet)

- **A. Baseline datum vs expanded spec.** Datum v1 has grade + `weight_kg` at mint, no per-stage quantities, no evidence.
  Spec wants grams, grade assigned by the factory, stage facts and evidence commitments. Moving grade is a change to
  `types.ak`, `rules.ak`, `types.ts`, mock, forms and tests, and changes script identity. **Plan:** finish the five-tx
  milestone on v1, then one team-approved `a/schema-v2` PR.
- **B. `TeaTrailSource` takes a mock `Party`.** In chain mode role must come from the wallet key hash via the registry.
  **Plan:** keep the interface; chain `Party = { id: paymentKeyHash, name, role }` resolved from the manifest; Fikry swaps
  `useParty` for a wallet provider in chain mode. Non-breaking, needs a heads-up to Fikry.
- **C. Two registries.** Dev (CLI, disposable keys) and demo (five Lace accounts) have different script identities, so lots
  minted under one are invisible to the other. Both are just manifests in `deployments/`. **Decided at D7b: a new
  `preprod-demo` deployment** (runbook under "D7b").
- **D. JSON import from outside `app/`.** README imports `contracts/cardano/plutus.json` by relative path; Turbopack may
  refuse files outside the app root. **Resolved at D7b:** the server builds transactions and reads the blueprint at runtime
  next to the manifest, so the browser never imports it (the production build is clean; a hosted deploy must ship the file).
- **E. New dependencies.** `@meshsdk/core` 1.9.1 (exact), `tsx` (dev, script and test runner using `node:test`). Mesh stays
  server-side where possible to keep the client bundle small.

## Findings from the funding work (affect the whole team)

- **Mesh's `BlockfrostProvider.fetchAddressUTxOs` swallows every error and returns `[]`** (`catch { return [] }`), so a bad key,
  rate limit or outage looks like an empty wallet. Reads for balances and confirmations therefore use `scripts/cardano/blockfrost.ts`
  (strict: only 404 means empty). When the real adapter (D6/D7) reads UTxOs it must not rely on that Mesh method either.
- **`app/tsconfig.json` target raised ES2017 -> ES2020** so BigInt literals (`15n`) typecheck; the guide requires BigInt for
  lovelace and quantities, and `next build` typechecks `src/`. Whole-project `tsc` is clean. Tell Fikry (shared file).
- **`.env.local` location:** Next.js reads `app/.env.local`; the scripts read that and the repo-root `.env.local`. Keep the key in
  `app/.env.local` so scripts and the app share it.
- Stale `tsconfig.tsbuildinfo` can replay old type errors after a config change; delete it if `tsc` disagrees with the config.
- **Mesh silently falls back to built-in (mainnet) cost models** if fetching them fails, which gives a script-data-hash mismatch at submit. D3 fetches `cost_models_raw` itself (strict) and passes it to the builder. Do the same in D4.
- **Mesh `txIn(...)` needs a 5th argument (`scriptSize`, 0)** when amount/address are supplied, otherwise it demands a fetcher. And it does not pass fully-specified inputs to the evaluator, so offline evaluation must be given every UTxO (done in the tests).
- **`@meshsdk/core-cst` is now a direct dependency** (pinned 1.9.1, same as `@meshsdk/core`): used for datum CBOR, tx inspection, and the offline evaluator in tests. Run `npm install` after pulling.

## Prioritised plan

1. D2 finish: fund the wallets (`cardano:fund`), then confirm the manifest matches (`cardano:derive -- --dev`).
2. D3: code done; run the runbook below. Exit: confirmed tx hash + `cardano:verify` VERIFIED.
3. D4: generic `advance` with required signer, same script, continuing output. Exit: 4 confirmed hashes.
4. D5: negative tests via evaluation (wrong role, skip stage, edit origin, double input, stale utxo).
5. D6: Blockfrost current-state + history, DTO matching `LotWithHistory`.
6. D7: `cardano.ts`, server routes, Lace connect, `NEXT_PUBLIC_DATA_SOURCE=chain` (built; needs a real Lace run).
7. D8, then D9 only if approved, then D10.

## Commands

```bash
# contracts (needs Aiken v1.1.24)
cd contracts/cardano && aiken check && aiken build
# app side (Node 22+)
cd app && npm install
npm run cardano:wallets                   # one time: writes ../.secrets/dev-wallets.json (git-ignored)
npm run cardano:derive -- --dev           # writes ../deployments/preprod-dev.json (public)
npm run cardano:balances                  # read-only: tADA per dev wallet (public addresses only)
npm run cardano:fund -- --dry-run         # show the plan, sign nothing
npm run cardano:fund                      # plan, confirm by typing "fund", submit, wait, verify
npm run cardano:prepare -- --role estate --dry-run   # shape the estate wallet (separate collateral UTxO)
npm run cardano:prepare -- --role estate
npm run cardano:mint -- --dry-run         # build + evaluate on the real chain, sign nothing
npm run cardano:mint                      # confirm by typing "mint"; signs, submits, waits, verifies
npm run cardano:mint -- --recover         # after a timeout/crash: finish or inspect, never mints anew
npm run cardano:verify -- --latest        # read-only on-chain check of the newest mint
npm run cardano:prepare -- --role all --dry-run      # four checkpoint roles (15 tADA each) -> 5 tADA collateral + the rest
npm run cardano:prepare -- --role all
npm run cardano:advance -- --lot <name> --role factory --dry-run   # build + evaluate on the real chain, sign nothing
npm run cardano:advance -- --lot <name> --role factory --note "CTC, 1180 kg"        # type "advance" to confirm
npm run cardano:advance -- --lot <name> --role broker --note "Lot 42"
npm run cardano:advance -- --lot <name> --role auctioneer --winner buyer-7 --price 1450 --auction-id auction-1   # demo-manual: stored on chain as demo-manual:auction-1
npm run cardano:advance -- --lot <name> --role exporter --note "HAM, container 7"
npm run cardano:advance -- --recover [--lot <name>] [--resubmit]   # after a timeout/crash; never advances anew
npm run cardano:verify -- --lot <name>    # read-only: current state + the whole journey, every tx checked
npm run cardano:negative -- --lot <name>  # D5: evaluation-only negative proofs for the lot's current stage (never signs or submits)
npm run cardano:negative -- --lot <name> --second-lot <name2>   # also the two-script-inputs case (both lots in the same stage)
npm run cardano:lots                      # D6: read-only list of every lot as the UI sees it (stage, journey length, history OK?)
npm run cardano:lots -- --lot <name>      # one lot as the exact JSON the UI receives (add --write to save evidence)
npm run dev                               # set NEXT_PUBLIC_DATA_SOURCE=chain in app/.env.local first: real Preprod lots; connect a registered wallet to write (D7b)
npm run test:cardano                      # 317 tests
npm run cardano:report                    # D10: offline; rewrites docs/CARDANO-TEST-REPORT.md from a real run
```

### Advance flags
`--lot <64-hex>` `--role <factory|broker|auctioneer|exporter>` `--note` `--winner --price <whole LKR> --auction-id` (Sold only; all three) `--dry-run` `--yes` `--timeout <sec>` (360) `--recover` `--resubmit`.
Exit codes: 0 recorded and verified, 1 nothing new submitted (error, declined, blocked, wrong role), 2 submitted but not confirmed/verified (run `--recover`, do not advance that lot again).

### Mint flags
`--region` (Nuwara Eliya) `--grade` (BOPF) `--weight <kg>` (1200) `--harvest-date YYYY-MM-DD` (today, UTC) `--note` `--dry-run` `--yes` `--timeout <sec>` (360) `--recover` `--resubmit`.
Exit codes: 0 minted and verified, 1 nothing new submitted, 2 submitted but not confirmed/verified (run `--recover`, do not mint again).

### Funding rules (`cardano:fund`)
- Unfunded = below 10 tADA, or no pure-ADA UTxO of at least 5 tADA (collateral). Each gets 15 tADA.
- A donor keeps at least 20 tADA after paying (covers the estate mint output, collateral, fees) plus a 0.5 tADA fee buffer.
- Recipients come only from `.secrets/dev-wallets.json`; there is no `--to`. One batched tx per donor.
- Flags: `--amount`, `--min`, `--reserve` (tADA), `--timeout <sec>`, `--yes`, `--ignore-pending`.
- Submitted hashes are saved in `.secrets/funding-pending.json`; a re-run waits for them instead of planning again.
- Exit codes: 0 verified, 1 nothing submitted, 2 submitted but not fully verified (do not resend).

## Evidence log (fill with real Preprod results only)

What each evidence file proves and how to reproduce it: `docs/evidence/README.md`. Generated numbers: `docs/CARDANO-TEST-REPORT.md`.

| Checkpoint | Asset ID | Wallet role | Tx hash | Output idx | Status | Explorer |
|---|---|---|---|---|---|---|
| Harvested | `78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c7333883bd148945d80b46c57c3c7e31f9bad9ca4193eee13c51d8addc433157c80` | Estate | `cced36a2a42332eb6ffd6b5d40b288d196279e1c17f37abd7a39af97bf069331` | | VERIFIED (`cardano:verify`) | https://preprod.cardanoscan.io/transaction/cced36a2a42332eb6ffd6b5d40b288d196279e1c17f37abd7a39af97bf069331 |
| Processed | `78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c7333883bd148945d80b46c57c3c7e31f9bad9ca4193eee13c51d8addc433157c80` | Factory | `3f5dae5a2ed53040ff49a0504ac3513151a60a3c390ca24e4e652ed568731220` | | VERIFIED (`cardano:verify` journey, 2 Dec 2026) | https://preprod.cardanoscan.io/transaction/3f5dae5a2ed53040ff49a0504ac3513151a60a3c390ca24e4e652ed568731220 |
| Brokered | `78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c7333883bd148945d80b46c57c3c7e31f9bad9ca4193eee13c51d8addc433157c80` | Broker | `78b5cdcbd67f6e190bc770b8aa900a0d6fb9c8e1308552b2e46ed582d4c54633` | | VERIFIED (`cardano:verify` journey, 2 Dec 2026) | https://preprod.cardanoscan.io/transaction/78b5cdcbd67f6e190bc770b8aa900a0d6fb9c8e1308552b2e46ed582d4c54633 |
| Sold | `78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c7333883bd148945d80b46c57c3c7e31f9bad9ca4193eee13c51d8addc433157c80` | Auctioneer | `d377eb0302a588e21ce8b7551c3bed4b61d7b438f0f79744daa5b46b56de716f` | | VERIFIED (`cardano:verify` journey, 2 Dec 2026) | https://preprod.cardanoscan.io/transaction/d377eb0302a588e21ce8b7551c3bed4b61d7b438f0f79744daa5b46b56de716f |
| Exported | `78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c7333883bd148945d80b46c57c3c7e31f9bad9ca4193eee13c51d8addc433157c80` | Exporter | `a882a0c302f5449fc16fc448e29c265dcd1c720af13c694550b69abe1057ad7b` | | VERIFIED (`cardano:verify` journey, 2 Dec 2026) | https://preprod.cardanoscan.io/transaction/a882a0c302f5449fc16fc448e29c265dcd1c720af13c694550b69abe1057ad7b |

Source commit: `483c638` + uncommitted D3/D4 work | Policy ID: `78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c73` / script address: `addr_test1wpu0dhwdlztwga76wyxdkahcaanqpj9jhp4y0455hk3ecuck8pzra` | Wrong-role evidence: CLI refusal on the real chain (`--role broker` on a Harvested lot: "only the factory can sign"), no tx; validator refusals on the real chain: D5 evaluation at Harvested (5 wrong-signer cases, all refused; `docs/evidence/d5-negative-harvested-299b51f6d821.json`) | Wrong-order evidence: D5 evaluation at Harvested on the real chain (skip a stage, no movement, both refused); backwards is offline only (needs a lot past Harvested) | Auction source: demo-manual (Sold checkpoint typed by hand: buyer-7, 1450 LKR, auction-1)

D5 on-chain negative proofs (evaluation only): 2 Dec 2026, lot `33883bd1…7c80` at Exported: 2 of 2 terminal attempts refused by the validator (`docs/evidence/d5-negative-exported-33883bd14894.json`). Lots `299b51f6…21ab` (mint tx `4dbd07b0…6821`) and `87c70e19…910c` (mint tx `8b75734a…5c5b`), both at Harvested, 2 Dec 2026: control accepted by the real validator, 21 of 21 tampered checkpoints refused, including the two-script-inputs case (`docs/evidence/d5-negative-harvested-299b51f6d821.json`). Refusals are generic script failures; the control is what shows which rule was broken. Not yet run on chain: Processed, Brokered, Sold.

D6 read-only chain read: 2 Dec 2026, `npm run cardano:lots` listed 5 lots on this deployment (4 at Harvested, 1 at Exported), all `historyOk: true`; lot `33883bd1…7c80` read back as 5 history rows with the right roles in order (`docs/evidence/d6-lot-33883bd14894.json`, list in `docs/evidence/d6-lots-preprod.json`).

Output index column left blank: `cardano:verify` does not print it. Full journey (mint + 4 checkpoints) printed VERIFIED with every per-step check PASS.
