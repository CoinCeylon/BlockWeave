# Remaining work, by person

Written 10 Dec 2026 by Gana's Cardano session, from what was checked in the repo and in the running app. Read your own
section first, then "Shared". Every item says **what**, **why it matters**, **how**, and **done means**. Nothing here
needs a seed phrase, a private key or a Blockfrost ID to be shared with anyone: share addresses, lot names and
transaction hashes only.

> **Dates to confirm together.** `TEAM-PLAN.md` says feature freeze 11 Dec and submission 14 Dec 12:00; the finish-line
> plan puts the video recording on 10–11 Dec and the finale on 17 Dec. Check which are current before planning the order below.

## Where we are (verified 10 Dec)

| Area | State |
|---|---|
| Cardano contract and off-chain code | Done and tested offline: 473 Cardano tests plus 109 Aiken checks pass. |
| Demo deployment `preprod-demo` | **Done.** `deployments/preprod-demo.json` is on `main`. Five lots are at **Brokered**, all with history OK on Preprod. |
| App on real chain data | **Works.** Lots, passports, wallet recognition and the mint request go through the real server (checked in a browser). The wallet used was a test wallet that declines to sign. |
| Lot codes in the lists | Done (the five identical lots can now be told apart). |
| Schema v2 | On `main` as server and CLI only, no screens. **Not part of the demo** (decided: stay on v1). |
| Midnight in the app | Wired and tested offline; **never run live from the app by this session**. |
| Real Lace signing of Sold and Exported | **Not done by anyone yet.** This is the main open risk. |
| Recorded demo | A first recording exists (Part A real data, Part B specimen mode). It is a base, not the final video. |

The five prepared lots (one each: video, two rehearsals, finale, spare). A lot can be sold at auction **once**.

| Use | Code | Lot name |
|---|---|---|
| Video, and the QR-scan lot once it is Exported | `F99EB295` | `f99eb2958674835010c2ae4a4618621cc04627bb9603c69a8d8e564f6a1ad43d` |
| Rehearsal 1 | `3DAE1682` | `3dae168260333e838cfd19a8442a84a6b469f9fe153ce5a8498de3eac96003ea` |
| Rehearsal 2 | `312BABCC` | `312babcc9f02b7e980a1c3e05fb430dba8d257994818ce535c31848469e264e7` |
| Finale | `2A7A7A9D` | `2a7a7a9d286a58219e6d191af9c61b26d2fc7021208296f35a48f2e9db7b8a16` |
| Spare | `88407440` | `88407440a44a5719548df509c7e260206429dbd07264029187eb84ef5a6c6bcd` |

## The order that matters (critical path)

1. **Gana:** one real Lace Sold and Exported on a spare lot (G1). Until this works, everything on stage is a risk.
2. **Gana + Kavishan:** one full rehearsal with the live Midnight auction and the real Sold (K1), on a rehearsal lot.
3. **Fikry:** public read-only copy online (F1), as soon as a lot is Exported.
4. **Everyone:** record the final video from the same flow, then the finale rehearsal.

---

## Gana (Person A, Cardano)

### G1. Sign Sold and Exported from real Lace on `preprod-demo` — **blocking**

- **Why.** Nobody has signed a Cardano step from Lace yet. The server, the registry and the transaction building are
  verified, and the wallet flow is tested against a wallet that declines, but a real Lace signature (network id, collateral,
  witness set returned by Lace) is the one thing not proven. If it fails, we find out on stage.
- **How.**
  1. Run the readiness check first (read only): `npm run cardano:check-address -- --auctioneer <Auction house address> --exporter <Exporter address>`. It must say ALL READY. If not, it says exactly what is missing (funds, or a separate 5 tADA collateral UTxO).
  2. Use the **spare lot** (`88407440…`) for this first try, so no rehearsal lot is spent. Set `TEATRAIL_DEPLOYMENT=preprod-demo` and `NEXT_PUBLIC_DATA_SOURCE=chain` in `app/.env.local`, run `npm run dev`, open http://localhost:3000.
  3. In Lace choose the **Auction house** account, press Connect Lace in the app. The top bar must show the account as a registered role (if it says "not a registered role", the wrong Lace account is selected).
  4. Auction page, spare lot. **The manual "record the sale by hand (demo)" form only appears when the Midnight service is NOT connected** (`NEXT_PUBLIC_MIDNIGHT` unset). With the service on, as on Kavishan's laptop, the spare lot needs a closed Midnight auction instead: ask Kavishan to run `npm run stage -- --lot 88407440a44a5719548df509c7e260206429dbd07264029187eb84ef5a6c6bcd --to closed` first, then press "Write result to Cardano passport" and sign in Lace. That is the better test anyway: it checks the real Sold path end to end. (To test the manual path instead, restart the app without `NEXT_PUBLIC_MIDNIGHT`.)
  5. Switch Lace to the **Exporter** account, reconnect, Checkpoint page, sign Exported.
  6. Check on chain: `$env:TEATRAIL_DEPLOYMENT = "preprod-demo"; npm run cardano:verify -- --lot 88407440a44a5719548df509c7e260206429dbd07264029187eb84ef5a6c6bcd` (read only), and open the lot page: five signed steps.
- **Done means.** One lot shows five signed steps on `preprod-demo`, `cardano:verify` passes, and you wrote it in the README ("No real Lace wallet run yet" line in "Honest limits") and in the checklist row D7. If Lace refuses, copy the exact error text (no keys) to the group; the likely causes are the wrong account selected, no separate collateral, or Lace on mainnet instead of Preprod.
- **Done (12 Dec, Kavishan).** Signed in real Lace (Chrome, on Gana's laptop) with Gana's two registered accounts (Auction
  house, Exporter) while Gana was ill; the recovery phrase never left that laptop. The app and bidder service ran on
  Kavishan's laptop through a local port forward. Spare lot `88407440` and rehearsal lot `3DAE1682` are both Sold (Bidder B,
  LKR 1,450/kg, reserve 1,200) and Exported, `cardano:verify` VERIFIED, 5 steps each. Ids: `docs/evidence/README.md` section 4.

### G2. Post the hand-over message in the group

- **Why.** The team does not yet know the deployment name, the lot names, or that v2 is not part of the demo.
- **What to post.** The five lot names (public); "use `TEATRAIL_DEPLOYMENT=preprod-demo` and `NEXT_PUBLIC_DATA_SOURCE=chain`"; "the Cardano deployment file is on `main`: pull"; "demo stays on schema v1, v2 is additive and not part of it"; "do not use a lot you need later for a rehearsal: a lot can be sold once".
- **Done means.** Posted, and Fikry and Kavishan confirmed they pulled `main`.

### G3. The "wrong transaction refused" video moment

- **Why.** It is the best 10 seconds of proof for the judges that the contract, not the app, refuses.
- **How (needs no spending).** With Lace connected as the **Exporter** account, try the **Sold** step on a Brokered lot. The server refuses before anything is built: "must be signed by the auctioneer. This wallet is the exporter." Record that, plus the evidence from `docs/evidence/` for the on-chain refusals at Harvested and Exported.
- **Done means.** One clean clip, and a line in the runbook shot list saying which one.
- **Clip not possible from the app (14 Dec).** The Sold button is not offered to the Exporter account, so a wrong account
  cannot try Sold on screen. The refusal proofs that exist instead: the real-Preprod evaluator refusals at Harvested and
  Exported (`docs/evidence/d5-negative-harvested-299b51f6d821.json`, `d5-negative-exported-33883bd14894.json`, on
  `preprod-dev`) and the offline tests against the same compiled validator (`docs/CARDANO-TEST-REPORT.md`).

### G4. Help Fikry put the read-only copy online (see F1)

- **Why.** The QR code encodes the address of the page it is shown on, so a QR shown from `localhost` cannot be scanned by a judge.
- **What you provide.** The Blockfrost **Preprod** key as a *server-side* setting only (never a `NEXT_PUBLIC_` variable, never committed), confirmation that `deployments/preprod-demo.json` and `contracts/cardano/plutus.json` are shipped with the deploy (the server reads the blueprint at runtime), and that no wallet or Midnight settings are needed.
- **Done means.** The public lot page shows the real five-step passport of the scan lot.

### G5. Optional hardening (only if time is left)

- **Negative proofs on the demo deployment.** `npm run cardano:negative` (evaluation only, no signing) with `TEATRAIL_DEPLOYMENT=preprod-demo` would give a refusal proof at **Brokered** with the five existing lots. In a hybrid deployment, cases that need the Lace roles are skipped: this has **not been run** on `preprod-demo`, so check what it says before quoting it. Today the real-Preprod proofs are at Harvested and Exported; Processed, Brokered and Sold are proven offline only (stated in the README).
- **After the finale.** Blockfrost Preprod access ends 30 Dec 2026. If the project should stay online after that, move reads to Demeter or Koios.
- **Do not start** v2 screens or v2 stage forms before the demo; the freeze applies.

---

## Kavishan (Person B, Midnight)

### K1. Rehearse a full live auction from the app, ending in a verified Sold — **blocking**

- **Why.** The Midnight side works on its own and the app side is wired and tested with fakes, but nobody has run the live chain from the app on `preprod-demo`: open, bids, reveal, close, then the server verifies the result on Midnight's ledger and writes Sold on Cardano. This is the centrepiece of the demo.
- **How.** Follow `docs/DEMO-RUNBOOK.md`, "Before": start the bidder service (`cd contracts/midnight && npm run service`), copy the printed `MIDNIGHT_AUCTIONEER_PK`, set `NEXT_PUBLIC_MIDNIGHT=service` and `MIDNIGHT_AUCTIONEER_PK` and `TEATRAIL_DEPLOYMENT=preprod-demo` in `app/.env.local`, restart the app, `npm run stage -- --lot <rehearsal lot> --to reveal --start 1500`, then do the last Lower price and Write result in the app. Use **rehearsal 1** (`3DAE1682…`).
- **Needs Gana.** The Sold signature must come from the **Auction house Lace account**, which has to be on the same computer and browser that runs the app. Agree now which laptop is the demo laptop.
- **Done means.** The lot page shows Sold with the winner and price and a working "Check the public record on Midnight" link. Note any step that took longer than 3 minutes.

### K2. Answer the one open question: what does `midnightResultRef` hold?

- **Why.** Schema v2 has a field for it and the adapter does not check it, because your 3 Dec answers do not say what it should contain (the other two questions, price in whole LKR per kg and the winner and auction id formats, were answered and are in `docs/SCHEMA-V2-MVP.md` section 12).
- **How.** One sentence in the group, for example "the transaction id of the closing transaction" or "not needed".
- **Done means.** Gana records it in the v2 doc. Not demo-blocking: v2 is not in the demo.
- **Answered (11 Dec, Kavishan).** It is not needed to check a sale: once an auction is CLOSED the contract allows no
  more changes, so the auction address alone fixes the winner and the price. If v2 keeps the field, it should hold the
  **transaction id of the closing `claimWin` transaction**; Kavishan will add that to the bidder service after the demo.
  Recorded in `docs/SCHEMA-V2-MVP.md` section 12. Nothing to do before the demo.

### K3. Make the Midnight tests pass from a fresh checkout

- **Why.** On a fresh clone, `npm run test:midnight` in `app/` fails one test (`auctionProvider.test.ts`) because it needs the Midnight workspace installed and compiled. Judges or teammates running the tests will see a red test and not know why.
- **How.** Confirm the steps in the README ("Run it": `cd contracts/midnight && npm install && npm run compile`) make it pass, and add a one-line note next to `test:midnight` if the order matters.
- **Done means.** A fresh clone following the README gets 8 of 8.
- **Done (10 Dec, Kavishan).** Following the README in order works: on a fresh clone with Compact 0.36.1,
  `contracts/midnight` gives 11/11 (`npm test`) and 12/12 (`test:service`), then `test:midnight` gives 10/10 (the
  "8" above counted the failing file as one test; it holds three). `test:midnight` now checks first that
  `contracts/midnight` is installed and compiled, and if not, stops with the exact command to run instead of a
  "Cannot find module" failure. Notes added in both READMEs.

### K4. Stage the finale auction and the video shots

**Reported by Kavishan, 11 Dec (not checked by Gana yet):** the bidder service is running on his laptop; the app is set
to chain + `preprod-demo` + service; rehearsal lot `3DAE1682` is staged at the reveal; video lot `F99EB295` has its 3
sealed bids. The spare lot `88407440` still needs `--to closed` for the first Lace signing (see G1 step 4). The plan he
proposes: Gana comes to his laptop, adds the Auction house and Exporter Lace accounts and types in the Blockfrost key;
then the first Lace signing on the spare lot, the live rehearsal on `3DAE1682`, and the video run on `F99EB295`
(about 2 hours; Midnight steps can take 2–3 minutes because Preview's indexer was down).

- **Why.** Every Midnight step takes about a minute; the finale must start from a staged auction.
- **How.** Per the runbook: finale lot (`2A7A7A9D…`) staged with `--to reveal --start 1500` shortly before; the video lot (`F99EB295…`) staged with `--to bidding` so the start of the reveal can be filmed. Keep the terminal that prints "what the world sees" visible: it is the privacy proof.
- **Done means.** Both lots are in the intended state, and the terminal output is captured next to the Auction page.

### K5. Test the fallback

- **Why.** If Midnight Preview is down on the day, the demo must not stop.
- **How.** With the service stopped, the auctioneer uses the manual sale form (it writes `demo-manual:` on chain and on the lot page). Rehearse that once with Gana so everyone can say it plainly: "this sale was typed in, not verified on Midnight".
- **Done means.** One lot sold by the manual path in rehearsal, or a decision not to rehearse it.

---

## Fikry (Person C, product and frontend)

### F1. Put a public read-only copy of the app online — **needed for the QR scan**

- **Why.** The QR on the passport holds the address of the page it is shown on. Shown from `localhost` it cannot be opened on a judge's phone.
- **How.** Deploy `app/` (for example on Vercel) in chain mode: `NEXT_PUBLIC_DATA_SOURCE=chain`, `TEATRAIL_DEPLOYMENT=preprod-demo`, and `BLOCKFROST_PROJECT_ID` as a **server-side** variable only (Gana provides it privately). Make sure the `deployments/` folder and `contracts/cardano/plutus.json` are included in the deploy. It needs no wallet, no bidder service and no Midnight settings: it only reads.
- **Then.** Open the lot page of the scan lot on a phone, scan the QR on a slide or printed page, and check that the page and the Midnight record link both open.
- **Done means.** A phone scan opens the real five-step passport. Write the public address in the runbook.
- **Depends on.** An Exported lot on `preprod-demo` (Gana, G1). Until then, test the page with any of the five Brokered lots.

### F2. Pull `main` and check the pages my change touched

- **Why.** The lot code (for example `F99EB295`) now appears in the Auction dropdown, the Checkpoint cards and detail panel, and the passport page. It was checked on desktop width only.
- **How.** Open `/checkpoint`, `/auction` and `/lot/<name>` at phone width. The Checkpoint cards must not overflow with the long lot name and badge.
- **Done means.** No overflow or overlap on a phone; if there is, fix the styling.

### F3. The final video

- **Why.** The recording made today is a base: Part A is real data, Part B is specimen mode with captions saying so. The final video should show the real flow once G1 and K1 work.
- **How.** Script: `docs/DEMO-FLOW-SCRIPT.md`. Recorder scripts: `recordings/recorder/` (they drive Chrome headlessly with `playwright-core`, port 3100 for chain mode and 3200 for specimen mode). The real Lace and Midnight parts need a screen recording of the live run (for example Win+Alt+R or OBS) because they cannot be scripted. Cut the Midnight waits in editing.
- **Check before sharing.** No seed phrase, key or Blockfrost ID visible anywhere, including the browser address bar and the terminal.
- **Done means.** A 2–4 minute video that states which parts are specimen and which are live.

### F4. Other items in the finish-line plan

The deck, interviews and README polish were not part of what this session checked. Confirm them against the finish-line plan.

---

## Shared (everyone)

| # | Item | Who | Done means |
|---|---|---|---|
| S1 | **Decide the demo laptop.** One laptop must hold the app, the bidder service, `.env.local` with the Blockfrost key, and a browser with Lace and both the Auction house and Exporter accounts. Importing a Lace account is done by its owner, never by sending a seed phrase in the group. | Gana and Kavishan | Named laptop; both Lace accounts show as registered roles on it |
| S2 | **Confirm dates** (freeze, submission, video, finale) from the note at the top. | All | One agreed schedule in the group |
| S3 | **Confirm the demo stays on v1.** v2 is on `main` but additive. Say so in the group so nobody changes it before the freeze. | Gana | Everyone has read it |
| S4 | **Lot discipline.** Use the lot table above. A lot can be sold at auction once; the video lot becomes the QR-scan lot. | All | No lot is used twice |
| S5 | **Secrets check before anything is shown or recorded.** No seed phrases, keys, Blockfrost ID, `.env*` or `.secrets/` content in the repo, screenshots, the video or the chat. | All | Each person checked their own screen |
| S6 | **Fallback table.** The runbook's "If something goes wrong" table is the plan; run through it once together. | All | Everyone knows the manual-sale path and what to say |

## What is deliberately not on this list

- **v2 screens and v2 stage forms:** not needed for the demo, frozen until after it.
- **Production concerns** (a production payload store, a trustless Midnight to Cardano bridge): outside the hackathon scope, and the README's "Honest limits" already says so.
