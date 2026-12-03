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
| Harvested | 268 | 3.01 | 890 | 6.36 |
| Processed | 417 | 3.81 | 1808 | 11.31 |
| Brokered | 526 | 4.40 | 2411 | 14.56 |
| Sold | 648 | 5.06 | 2903 | 17.21 |
| Exported | 844 | 6.11 | 3491 | 20.38 |

v1 today: 146 bytes, about 2.35 ADA. "Typical" uses the spec's demo values; "worst case" fills every text field to the 96-byte cap and every number to its 10^15 cap. Even the worst case is about 21% of the 16 KiB transaction limit for the datum alone. **Reading:** the datum size is not the blocker. The funding rules are: a worst-case Exported output locks about 20 tADA, so the dev wallets (15 tADA each) and the mint seed minimum (10 tADA) need re-checking if long values are allowed.

**Not measured:** total transaction size (it also carries the script and inputs), script execution memory and steps, and fees. These need the compiled v2 validator and wait for the v2 contract (Aiken now runs in WSL).

## 5. Open decisions (need an owner before contract work)

1. Option B confirmed by the team (and the 10 Dec go or no-go).
2. Money in cents per kg: Kavishan confirms Midnight can report it. Fikry confirms the UI.
3. `note` dropped from the datum, or kept off chain inside the committed payload.
4. Where public payloads live (digests need a store). Proposed for the MVP: a server-side store keyed by digest, public read route, journal for pending transactions. The restricted evidence store is out.
5. Rounding rule, bounds (96-byte text cap) and the participant id to key hash mapping.
6. Aiken v1.1.24 now runs inside WSL Ubuntu on the Cardano machine (the Windows build is blocked by Application Control), so contract work is possible. The team should know the contract is built and tested there.
