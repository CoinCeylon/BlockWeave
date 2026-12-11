# Schema v2, MVP profile: scope for sign-off

**Branch:** `a/schema-v2` (not merged; `main` stays on v1 until the team agrees). **Source spec:** `TeaTrail-Full-Schema.md` (proposed schema v2, 3 Dec 2026, "not deployed or approved"), sections 4 to 6, 9 and Appendix B. **Status:** step 1 (agree the profile) and step 2 (benchmark) of the plan in the team's design proposal. No contract or app code is changed yet.

This page is the one table everybody signs off before any contract work starts.

## 1. What is in the MVP

In: the spec's on-chain core (section 6) as the datum; grams, day numbers and cents per kg; grade set once at Processed; the explicit sale `source`; full-lot sale and export; one SHA-256 digest per checkpoint; the validator rules in section 3 below; the five stage forms limited to the Appendix B minimum field groups.

Out (documented as future work): the restricted evidence store and access control; split lots, blends and partial shipments; the optional and recommended fields of the full forms (Appendix A); multiple sale attempts per lot; reading v1 and v2 side by side in one app instance.

## 2. The datum (on-chain core)

`LotDatumV2`, from spec section 6. Groups after the first are empty until their stage; all earlier groups and digests are preserved.

| Group | Fields | Added at |
| --- | --- | --- |
| Header | `schemaVersion` (2), `lotName`, `lotId`, `estate` (key hash), `stage`, `holder` (key hash) | Harvested |
| Origin | `estateId`, `estateName`, `teaLandRegistrationNo`, `teaRegion`, `harvestBatchNo`, `harvestDay`, `greenLeafWeightG`, `intendedFactoryId` | Harvested |
| Processing | `factoryId`, `factoryRegistrationNo`, `leafReceivedDay`, `receivedGreenLeafWeightG`, `rejectedLeafWeightG`, `manufacturingBatchNo`, `manufacturingDay`, `teaType`, `manufacturingMethod`, `teaGrade`, `madeTeaWeightG`, `factoryInvoiceNo`, `sellingMark`, `packageCount`, `dispatchNetWeightG` | Processed |
| Brokerage | `brokerId`, `brokerRegistrationNo`, `brokerCode`, `receivedDay`, `receivedWeightG`, `receivedPackageCount`, `sampleWeightG`, `auctionSaleNo`, `auctionLotNo`, `auctionQuantityG`, `scheduledAuctionDay` | Brokered |
| Sale | `auctioneerId`, `saleAttemptId`, `source` (`midnight` or `demo-manual`), `midnightAuctionId`, `midnightResultRef`, `winnerId`, `winningPriceMinorPerKg`, `soldQuantityG`, `totalSaleMinor`, `finalizedAtMs`, `saleConfirmationNo` | Sold |
| Export | `exporterId`, `exporterRegistrationNo`, `receivedDay`, `receivedWeightG`, `finalProductBatchNo`, `packagingType`, `destinationCountry`, `exportedWeightG`, `shipmentDay`, `shipmentCommitment`, `authorizationCommitment`, `cusdecCommitment` | Exported |
| Digests | `checkpointDigests`: one SHA-256 per confirmed stage, in order | every stage |

Units: weights whole grams; dates UTC day numbers; timestamps epoch milliseconds; money LKR minor units (cents) per kg; hashes SHA-256 (32 bytes); text at most 96 UTF-8 bytes. Fixed constants (country LK, currency LKR, price per kg) are implicit.

Changes from v1 worth noticing: `note` is no longer in the datum; the grade is empty until Processed; the Sold `source` replaces the D8 `demo-manual:` prefix.

## 3. Validator rules (MVP)

State: exact groups per stage, nothing later filled early, everything earlier preserved, exactly one new digest, one continuing NFT output at the same script, `Exported` final. Signers: unchanged (right role, right order). Grade: set at Processed, immutable. Quantities, all positive: made tea at most received minus rejected; dispatch equals made tea; broker received equals dispatch; auction quantity equals received minus sample; sold equals auction quantity; exporter received equals sold; exported equals received. Money: `totalSaleMinor = (priceMinorPerKg * soldQuantityG + 500) / 1000`. Dates: receipt not before harvest, manufacture not before receipt. Sale: `source` is one of two values; a `demo-manual` sale carries no Midnight auction id or result reference. Export: the three commitments are 32 bytes. These come from the spec's V01 to V21; items the validator cannot check (payload matches digest, Midnight finality, registrations, document authenticity) stay with the application.

## 4. Benchmark (step 2, partly done)

`npm run cardano:bench-v2` builds the section 6 datum as real Plutus Data and measures its CBOR size. Results on 3 Dec 2026, formula as in the app (Preprod 4310 lovelace per byte, 25% headroom):

| Stage | Typical datum (bytes) | Typical min ADA | Worst case (bytes) | Worst-case min ADA |
| --- | ---: | ---: | ---: | ---: |
| Harvested | 264 | 2.99 | 886 | 6.34 |
| Processed | 413 | 3.79 | 1804 | 11.29 |
| Brokered | 522 | 4.38 | 2407 | 14.54 |
| Sold | 644 | 5.04 | 2899 | 17.19 |
| Exported | 840 | 6.09 | 3487 | 20.35 |

v1 today: 146 bytes, about 2.35 ADA. "Typical" uses the spec's demo values; "worst case" fills every text field to the 96-byte cap and every number to its 10^15 cap. Even the worst case is about 21% of the 16 KiB transaction limit for the datum alone. **Reading:** the datum size is not the blocker. The funding rules are: a worst-case Exported output locks about 20 tADA, so the dev wallets (15 tADA each) and the mint seed minimum (10 tADA) need re-checking if long values are allowed.

**Measured since:** script execution cost and compiled script size (section 6), and the size and fee of real built transactions (section 8).

## 5. Open decisions (need an owner before contract work)

1. Option B confirmed by the team (and the 10 Dec go or no-go).
2. Money in cents per kg: Kavishan confirms Midnight can report it. Fikry confirms the UI.
3. `note` dropped from the datum, or kept off chain inside the committed payload.
4. Where public payloads live (digests need a store). Proposed for the MVP: a server-side store keyed by digest, public read route, journal for pending transactions. The restricted evidence store is out.
5. Rounding rule, bounds (96-byte text cap) and the participant id to key hash mapping.
6. Aiken v1.1.24 now runs inside WSL Ubuntu on the Cardano machine (the Windows build is blocked by Application Control), so contract work is possible. The team should know the contract is built and tested there.

## 6. Contract status (3 Dec 2026)

Written on `a/schema-v2`: `contracts/cardano/lib/teatrail/types.ak` (the v2 datum), `rules.ak` (the rules in section 3), `validators/lot_tracker.ak` (mint and spend), `fixtures.ak`, and two test files (`rules_test.ak`, `rules_fields_test.ak`). The v2 blueprint is `contracts/cardano/plutus.v2.json`. `plutus.json` is still v1, so the v1 tooling and its 317 offline tests are untouched; at the cutover step the new blueprint replaces it. Run Aiken on this machine with `npm run aiken:wsl -- check|fmt|build` (needs `AIKEN_WSL_BIN`, see `app/scripts/cardano/aiken-wsl.ts`).

**Result.** Aiken v1.1.24: 109 checks, 0 errors, 0 warnings (101 rule and journey checks, plus 8 parity checks added with the TypeScript codec: seven pinned-CBOR tests and one Midnight and bulk-export journey). The tests drive the real validator handlers through the whole mint-to-export journey, and add one test per rule, each changing exactly one thing from a passing lot.

**Mutation check.** A passing test does not prove a rule is tested, so each single-line rule in `rules.ak` was disabled in turn (106 variants) and the suite re-run. The first sweep left 17 variants alive (rules no test exercised). Two were redundant, implied by other rules (positive received weight, and rejected not above received), and were removed. The other 15 got targeted tests (8 new tests, 93 to 101 checks) and were re-swept: every one is now caught. Not covered by this method: the multi-line rules (for example the total-sale equality) and the validator handlers' own expects; those are covered by the journey and handler tests.

**Execution cost** (the Aiken test harness, so a lower bound; the real on-chain figure adds script-context decoding): a mint is about 0.34 M memory units and 117 M CPU steps; a checkpoint is about 0.73 M and 249 M, against the Preprod per-transaction limits of 14 M and 10 G (roughly 5% and 2.5%).

**Script size.** The compiled v2 validator is 5,993 bytes against 2,361 for v1. A checkpoint transaction carries the script, so the worst case is about 6.0 KB script plus up to 3.5 KB datum plus inputs and signatures. My first estimate was 10 to 11 KB; building real transactions (section 8) measured 7.0 to 7.5 KB, so the estimate was too high.

**Judgement calls the team must confirm** (the spec is silent or only proposes them): dates are compared as UTC days (the spec asks for an agreed Sri Lanka business-date zone); the broker's package count must equal the factory's; the factory must receive exactly the weight the estate declared; `intended_factory_id` and `winner_id` are descriptive strings, not tied to key hashes on chain, so the validator does not check that the intended factory processed the lot or that the winner is the exporter.

**Not done:** the TypeScript side (codec, builders, digests and payload store, forms, deployment manifest, on-chain proof) and the cutover of `plutus.json`.

## 7. TypeScript codec (3 Dec 2026)

`app/src/lib/cardano/v2/types.ts` and `codecs.ts` (v1 code is untouched; v2 lives beside it). All integers are `bigint`, because a sale total can exceed 2^53. The encoder and decoder are driven by one table per group in on-chain order, so a field cannot be encoded in one place and decoded in another.

**Parity with Aiken, the decisive check.** Aiken serialised its own seven fixture datums (Harvested, Processed, Brokered, Sold, Sold with a Midnight sale, Exported, Exported with bulk packaging). Those bytes are pinned in `contracts/cardano/lib/teatrail/parity_test.ak` (Aiken fails if its serialisation ever changes) and in `app/tests/cardano/fixtures/aiken-v2-datums.json`. The TypeScript tests decode Aiken's bytes to the same fields as the TypeScript fixtures, re-encode those fields to the exact same bytes, and check that the two pinned copies agree. The sizes also match the earlier benchmark exactly (264, 413, 522, 644, 840 bytes).

**Also covered** (`app/tests/cardano/codecsV2.test.ts`, 35 tests): day numbers and real calendar dates only; grams; the half-up sale total with the same cases as the Aiken tests; a round trip at the 10^15 caps with a 10^27 sale total; strict decoding (a v1 datum, a wrong version, bad constructors, wrong field counts, wrong types, invalid UTF-8 are all refused); and 46 ways a single datum can be malformed, each reported. The codec was also broken on purpose in four places (swapped fields, swapped enum order, no rounding, an oversized-text rule) and the tests caught each.

**What a codec checks and does not.** `datumV2Problems` mirrors the contract rules that need only one group (text bounds, hash lengths, which groups exist at which stage, digest count, within-group quantities and the sale total). Rules that compare groups (received equals declared, broker receipt equals dispatch, export equals sold, chronology across stages) belong to the transition builder, which is the next step. Decoding judges shape, not values: the chain is the authority.

**Slightly stricter than the contract, on purpose:** NFC-normalised text and no control characters (the spec asks for it), and an uppercase two-letter ISO country code.

**Still not done:** the transition builders and their safety checks, canonical JSON and the digests with the payload store, the forms, a new deployment manifest, and a real on-chain proof.

## 8. Transaction builders (3 Dec 2026)

`app/src/lib/cardano/v2/`: `rules.ts` (the contract's rules in TypeScript), `mintTx.ts`, `advanceTx.ts`. They follow the v1 builders: pure with respect to the network, built against the real compiled validator, and the serialised transaction is re-read before anyone signs. A checkpoint takes the role's group plus the digest of its public envelope (the digest and its store are the next step); the builder derives the next stage, the holder, and the appended digest itself.

**Rule mirror.** `transitionProblems` and `mintProblems` repeat `rules.ak` rule for rule, with a readable message each, so a bad checkpoint is refused in words before a wallet is asked to sign. `checkpointProblems` adds the spec's stricter per-datum checks (NFC text, control characters, ISO country code). The mirror covers the cross-group rules the codec could not: received equals declared, broker receipt equals dispatch, auction quantity is received minus sample, the whole lot sold, the sale total, export equals sold, and the chronology across stages.

**Measured on real built transactions** (evaluated by the compiled v2 validator, default cost models, unsigned):

| Transaction | Size (bytes) | Fee (lovelace) | ADA locked with the NFT |
| --- | ---: | ---: | ---: |
| Mint (Harvested) | 6,954 | 487,481 | 3.00 |
| Checkpoint to Processed | 7,027 | 505,555 | 3.80 |
| Checkpoint to Brokered | 7,136 | 510,600 | 4.40 |
| Checkpoint to Sold | 7,258 | 518,671 | 5.10 |
| Checkpoint to Exported | 7,454 | 530,591 | 6.10 |

All are well under the 16 KiB transaction limit and the 1 ADA fee guard. Typical values only; a worst-case datum (every text field at 96 bytes) adds up to about 2.6 KB and locks up to about 20 tADA (section 4). The mint builder now requires the seed to cover what the NFT locks plus a 3 ADA allowance, because v2 locks more than v1.

**Differential test, the decisive check.** The mirror is run against the REAL validator on 357 mutated datums, and they must agree on every one. The mutations are generated field by field from the datum itself (every number nudged up, down, to zero, to a huge value and to its negative; every text emptied, made 97 bytes, extended and shortened; every commitment emptied or the wrong length), plus every role signing and being recorded as holder, header and digest edits, groups missing, early, dropped or edited, and the Midnight and demo-manual source rules. Result: 318 checkpoint datums (the validator accepted 80 and refused 238) and 39 mint datums (accepted 12, refused 27): **0 disagreements**. To prove the test can fail, two rules were removed from the mirror in turn; it reported 7 and 5 disagreements.

**Also covered** (`app/tests/cardano/buildersV2.test.ts`, 14 tests): the mint and all four checkpoints in order, a Midnight sale and a bulk export, wallet signing keeps the transaction id, builder refusals for every stage with the contract's reasons, and the safety re-read refusing a changed datum, TTL, locked ADA, NFT, signer, script address, wallet or a datum that breaks a rule.

**Still not done:** canonical JSON and the digests with the payload store (the builders take the digest as input), the server routes and forms, a v2 deployment manifest, the evaluation-only negative proofs against the v2 script on Preprod, and a real Preprod mint and journey.

## 9. Digests and the payload store (4 Dec 2026)

`app/src/lib/cardano/v2/`: `canonical.ts`, `envelope.ts`, `payloadStore.ts`, `payloadStoreFile.ts`. The builders already took a digest as input; this step produces it.

**What a digest is.** `SHA-256( "TeaTrail/checkpoint/v2\n" + canonical JSON of the checkpoint envelope )`. The envelope is the public record of one checkpoint: the asset, lot, role, participant, signer, previous stage and next stage, the declared event time, the declaration version "2.0", the stage's data, the evidence commitments, and the output it spends (or, for the mint, its seed). The transaction's own hash, output index and block time are never part of it, because they exist only after submission. The "TeaTrail/checkpoint/v2" prefix keeps a checkpoint digest from ever colliding with a hash of anything else.

**Canonical JSON is RFC 8785**, implemented in one small dependency-free file (`canonical.ts`) and checked against the RFC's own worked examples: the section 3.2.4 example, the section 3.2.3 key-order example (UTF-16 code units, so an emoji sorts before U+FB33), and the number-serialisation vectors. Quantities travel as decimal strings, so nothing above 2^53 is ever serialised as a number. bigint, undefined, NaN, Infinity, Dates, Maps and lone surrogates are refused.

**Wire form of the data.** The envelope's `data` is the stage's on-chain group in wire form: quantities as decimal strings, day numbers as YYYY-MM-DD, the sale instant as an ISO 8601 UTC time with milliseconds, and the implicit constants (`originCountry` LK, `currency` LKR, `priceBasis` per-kg) written out. Parsing back is strict: unknown, missing or mistyped fields, malformed numbers, impossible dates and wrong constants are refused. **MVP simplification:** `data` carries exactly the on-chain group and no extra optional fields, so the read side can compare the stored payload with the datum field for field. The digest still adds what the datum cannot hold (asset, role, signer, previous output or seed, event time, evidence commitments).

**Verification** (`verifyCheckpointPayload`): the payload's digest is the one the datum recorded for that stage; it names the same asset, lot, stage and signer as the datum; its data equals the datum's group; and it names the output the transaction really spent (or the seed the mint consumed). The result is `verified`, `mismatch` (with every reason) or `unavailable` (the payload could not be fetched). A payload that does not match is never shown as verified, and a missing one is never hidden.

**The store** is content addressed: keyed by the digest, so a wrong payload under a right key is detected on every read (not valid JSON, not in canonical form, does not hash to its key, not a valid envelope), and putting the true content over a corrupted entry is refused rather than silently repaired. Two implementations sit behind one interface: in memory (tests, caches) and a file-backed server store (one canonical JSON file per digest, atomic writes, the digest validated before it touches a path). **Open decision, still for the team:** where public payloads live in production (a database, IPFS or other). The file store is a demo default; swapping it changes one class. The restricted evidence store stays out of the MVP.

**Order around a transaction:** store the payload first, then build and submit, so a confirmed checkpoint can never point at a digest nobody can open.

**Verified.**
- 29 tests: `canonicalV2.test.ts` (10) and `envelopeV2.test.ts` (19), plus an end-to-end test in `buildersV2.test.ts`: a mint and four checkpoints built against the real v2 validator, each carrying a real envelope digest, every payload stored first and then verified against the datum the chain recorded and the outputs actually spent.
- The digest binds every field: each of about 24 to 40 leaves per envelope was changed in turn and the digest changed every time.
- Pinned vectors (`tests/cardano/fixtures/envelope-v2-digests.json`) hold the canonical text and digest of five envelopes.
- **Browser parity.** The exact canonicalizer and digest source was bundled and run in the in-app browser (Chromium, secure context): all five pinned canonical texts and digests are identical to Node, and so are the RFC's non-ASCII key order, string escaping and number examples.
- Mutation checks: reversing the key sort, dropping the domain prefix, ignoring the signer, ignoring the previous output and not re-hashing on read were each caught.

**Still not done:** the server routes (prepare, store, submit, status), the stage forms, a v2 deployment manifest, the negative proofs against the v2 script on Preprod, and a real Preprod mint and journey. Extra optional public fields beyond the on-chain group and the restricted evidence store are out of the MVP.

## 10. Server routes (4 Dec 2026)

Eight routes under `/api/cardano/v2/`, beside the unchanged v1 routes, so the v1 demo keeps working: `config`, `lots`, `lots/<name>`, `payloads/<digest>`, `tx/prepare`, `tx/submit`, `tx/status/<hash>`, `wallet`. Each Next route file is a one-line wrapper over a handler in `app/src/lib/cardano/v2/apiV2.ts`, which takes a standard Request and returns a standard Response, so every status code is tested without a running server.

**Deployment.** A v2 deployment is a different script, so it has its own manifest: `deployments/preprod-v2-dev.json` (`npm run cardano:derive -- --roles <addresses.json> --v2 --name preprod-v2-dev`, which reads `contracts/cardano/plutus.v2.json`). It uses the same five dev role keys, so it has a new policy id (`ff363d06…`) and script address (`addr_test1wrlnv0gx…`) and starts empty. The server reads it from `TEATRAIL_DEPLOYMENT_V2` and proves the v2 blueprint reproduces the manifest before it enables any write; the v1 and v2 loaders refuse each other's manifests with a clear message.

**Prepare** (`POST tx/prepare`). The client sends the stage's data in wire form (decimal strings, ISO dates). The server parses it strictly, builds the public envelope and its digest, builds the transaction against the real v2 validator, and only then **stores the public record and returns the unsigned transaction**. A refused checkpoint stores nothing, and if storing fails nothing is handed out to sign, so a confirmed checkpoint can never point at a digest nobody can open. The wallet user sees a plain summary (grade and made tea, price and total in LKR, the digest, the fee). A Midnight sale is refused unless a verifier confirmed it (the D8 rule, now carried by the explicit `source` field instead of a label prefix); a manual sale needs none.

**Submit and status** reuse the v1 logic unchanged: not an open relay (the token binds the transaction hash, the witness must be the required signer, the transaction id must not change), and a submit or confirmed status drops the read cache.

**Read model** (`lots`, `lots/<name>`). The v1 history walk plus a payload check per checkpoint: the record is fetched by the digest the chain recorded and verified against the datum and the output actually spent. Each row is `verified`, `mismatch` (with reasons) or `unavailable`, and only a verified envelope is passed on. A missing or corrupted record never hides the lot and never turns `historyOk` false; a history that breaks the contract's rules, a mint whose seed does not derive the lot name, or a current datum that differs from the last checkpoint's is reported in `chain.problems`. Nothing crossing the API is a bigint.

**Verified.**
- 23 tests in `routesV2.test.ts`: the whole journey through the handlers (mint and four checkpoints; every record stored first, readable by digest, the lot reading back with all five rows verified); wire parsing refusals; contract rules returned in words with nothing stored; storage failure; Midnight sales with and without a verifier; submit not an open relay; missing, corrupted and swapped payloads; chain-side problems; read-only server; 503 and 502 and redaction; the read cache; configuration loading; display helpers; and a scan that the v2 server files hold no keys.
- Mutation checks: removing the payload store, the Midnight verifier requirement, the payload verification and the rule check between checkpoints were each caught (the last one first survived, which exposed a missing test, now added).
- **Real Preprod, nothing signed or submitted** (dev server, strict Blockfrost reads): `config` reports schema 2 and `writable`; `lots` is empty (nothing minted on the v2 script yet); an unknown lot is 404; the dev estate address is recognised as the estate. A v2 mint prepared by the route was built and evaluated by **Blockfrost's real script evaluator and accepted**: 6,960 bytes, fee 0.49 tADA, 3.10 tADA locked. Its public record was stored under its digest and read back. The Blockfrost key appeared in none of the 6 responses checked. The production build compiles with the eight routes and no warnings.

**Still not done:** the stage forms and the wallet screens for v2, the negative proofs against the v2 script on Preprod, and a real Preprod mint and journey (the v2 mint above was only built and evaluated, never submitted; section 11 adds the commands for these). Housekeeping to add: a record stored for a transaction that is never signed stays in the store as a harmless orphan. The production home of the payload store is still a team decision.

## 11. Preprod proof commands (4 Dec 2026)

Four commands run the real v2 journey on Preprod before any form is built. All run from `app/`; from a git worktree set `TEATRAIL_SECRETS_ROOT` to the folder that holds `.secrets/` and `.env.local`. Only the user signs and submits; nothing here signs on its own.

| Command | What it does | Can it change the chain? |
|---|---|---|
| `npm run cardano:mint-v2 [-- --dry-run]` | Builds the mint with the same prepare code the server routes use, has the Preprod evaluator run the real v2 validator, prints the plan. Without `--dry-run`: you type `go`, then it stores the public record, signs with the estate wallet, journals, submits, waits, verifies. | Only after the typed `go` |
| `npm run cardano:advance-v2 -- --lot <64-hex> [--dry-run]` | Same for the next checkpoint, signed by the right role wallet. Uses demo data that always satisfies the rules (`v2/demoData.ts`); the sale is a labelled demo-manual one. | Only after the typed `go` |
| `npm run cardano:verify-v2 [-- --lot <64-hex>]` | Read only: chain history, every public record found by its on-chain digest and checked against the datum and the spent outputs. | No: no wallet, no key |
| `npm run cardano:negative-v2 -- --lot <64-hex>` | Evaluation only: the control (the valid next checkpoint) must be accepted, every deliberate defect (about 90 per stage) must be refused by the real validator, as the TypeScript rule mirror says in advance. Saves `docs/evidence/d9-negative-v2-<stage>-<lot>.json`. | No: no signing or submission code, no mnemonic |

**Safety model** (same as the v1 runners): the public record is stored before anything is signed; the signed transaction is journaled in `.secrets/v2-journal.json` before it is submitted; every transaction has a TTL, so expiry is proof of failure; a new step is refused while an earlier one is neither confirmed nor expired; `--recover` finishes or inspects an earlier attempt and `--resubmit` is explicit. Exit codes: 0 recorded and verified, 1 nothing new submitted, 2 submitted but not confirmed or verified yet (do not repeat the step; use `--recover`). Public records go to `TEATRAIL_PAYLOAD_DIR`, else `.secrets/payloads/<deployment>`; point the dev server at the same folder.

**Verified so far.** 8 offline tests for the proof machinery against the real validator, including three that prove the proof can fail (an evaluator that accepts everything, one that is unreachable, a refused control); 2 for the verification lines; 18 for the step runner; 6 for the demo data; the differential test now draws its cases from the same generator the Preprod proof uses (305 datums, 0 disagreements). **On real Preprod (10 Dec 2026).**
- **Mint.** The user ran `cardano:mint-v2`: lot `TT-V2-202612100323` (`4f5d0b98…c09a`) was minted on the v2 script in tx `9e93b5f9…e986` (journal status confirmed). `cardano:verify-v2` then reads it back with every check passing: chain history, and the one public record found by its on-chain digest `11ac4d79…eeb2` and verified against the datum and the spent output.
- **Negative proof at Harvested** (`docs/evidence/d9-negative-v2-harvested-4f5d0b981d07.json`, evaluation only, nothing signed or submitted): the control (the valid Harvested to Processed checkpoint) was accepted by the real validator; 87 generated cases, 23 accepted and 64 refused by the validator, each exactly as the TypeScript rule mirror said in advance (0 wrong, 0 inconclusive). PROVEN.
- **The whole journey.** The user then ran `cardano:advance-v2` four times (typed `go` each time) and the same lot went Harvested, Processed (tx `62beaca9…`), Brokered (`dee97a04…`), Sold (`9f759634…`, a labelled demo-manual sale), Exported (`44ed3148…`). Every journal entry is confirmed, and `cardano:verify-v2 --stage Exported --checkpoints 5` passes every line: chain history, and all 5 public records found by their on-chain digests and verified against the datum and the spent outputs.
- **Negative proof at Exported** (`docs/evidence/d9-negative-v2-exported-4f5d0b981d07.json`, evaluation only): 3 of 3 attempts to move a finished lot (export it again, reopen it as Harvested, a stranger rewriting the export group) were refused by the real validator, as the rule mirror said. PROVEN.
- **Gap, stated plainly.** The negative proofs for Processed, Brokered and Sold were not run on Preprod: the proof needs the lot's CURRENT script UTxO as an input, and the journey went straight through. Those transitions are covered offline by the real compiled validator (differential test, 305 datums, 0 disagreements) and the Harvested to Processed transition on Preprod; the later three can be run on Preprod by minting another lot and running `cardano:negative-v2` between steps.

## 12. Midnight sales on v2 (10 Dec 2026)

A v2 Sold checkpoint can now be a real Midnight sale. The v2 server uses the SAME server-side verifier v1 uses (`src/lib/midnight/saleVerifier.ts`, turned on by `MIDNIGHT_AUCTIONEER_PK` in `app/.env.local`), through a small adapter (`v2/saleVerifierV2.ts`) that converts a v2 sale to the v1 shape. There is one set of Midnight rules for both schemas: the auction is closed, was run by TeaTrail's auctioneer key, is for this lot, and its winner and price equal the sale's. Without the key the server refuses Midnight sales and the labelled demo-manual sale stays the only option. A refusal stores nothing; an unreachable indexer is reported as such and never counts as a pass.

**Mapping.** `winnerId` is the Midnight winner, `midnightAuctionId` is the auction contract address (64 hex), and `winningPriceMinorPerKg / 100` is the whole-rupee price per kg that a Midnight auction records. A price with cents (for example 1,250.50 per kg) cannot match a whole-rupee auction and is refused in words before Midnight is asked. Quantity and total are not on the Midnight ledger; the total is fixed by the contract's formula.

**Answers from Person B (Kavishan, 3 Dec) against the v1 contract, and what is still open.**
1. Price: `winningPrice` is a whole number, **LKR per kg**. Answered; this is what the adapter assumes. Whether v2 may carry cents is still a design choice: a price with cents is refused for Midnight sales.
2. Winner: a 32-byte hash of the bidder's Midnight secret key, **64 hex characters**; the auction id is the **contract address, 64 hex**. Answered; the demo-manual path keeps readable labels, and the forms must offer each only for its own sale source.
3. `midnightResultRef`: **answered by Kavishan on 11 Dec.** It is not needed to check a sale: once an auction is CLOSED the contract allows no more changes, so the auction address alone fixes the winner and the price. If v2 keeps the field, it should hold the **transaction id of the closing `claimWin` transaction** (he will add it to the bidder service after the demo). The v2 adapter does not require it, and nothing changes before the demo.

Also from his answers: the fifth check (the auction was run by TeaTrail's auctioneer key, `MIDNIGHT_AUCTIONEER_PK`) is the one in the shared verifier, and his view for the demo is to stay on v1 (the v2 work is not part of the demo).

**Verified.** 7 tests in `saleVerifierV2.test.ts` (the mapping, every refusal, an unreachable indexer, the environment switch) and one end-to-end test in `routesV2.test.ts` through the real adapter and the real Midnight verifier with a fake ledger reader: a matching ledger lets the sale through and stores the record; a different price is refused and stores nothing; cents are refused; an unreachable indexer is reported. Three deliberate breaks of the adapter (no whole-rupee check, a changed winner, the wrong auction id field) were each caught. NOT verified: a real Midnight auction against a real Cardano v2 lot (the Midnight side runs on Preview and needs the auctioneer key and a deployed auction).

