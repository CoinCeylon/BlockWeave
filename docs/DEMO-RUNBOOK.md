# Demo runbook: video and finale

How to run the full TeaTrail journey on real test networks, for the demo video (recorded 10-11 Dec) and the finale
(17 Dec). Owner of this file: Kavishan (Person B). The Cardano steps are Gana's; check them with him.

## The one thing to remember

**Every Midnight step takes about a minute** (a zero-knowledge proof plus a block). A full auction from scratch is
about 8 minutes, so it is always **prepared before** the camera or the stage, with `npm run stage`. Live, we only
do the last step or two.

**A lot can be sold at auction only once.** Each recording, rehearsal and the finale needs its own lot at
**Brokered**. **Five lots at Brokered are ready** on the `preprod-demo` deployment (`deployments/preprod-demo.json`, on
`main`): use one for the video, two for rehearsals, one for the finale and keep one spare. The lot codes the app shows
(and the full names to pass to `npm run stage -- --lot <lot>`):

```
F99EB295  f99eb2958674835010c2ae4a4618621cc04627bb9603c69a8d8e564f6a1ad43d
3DAE1682  3dae168260333e838cfd19a8442a84a6b469f9fe153ce5a8498de3eac96003ea
312BABCC  312babcc9f02b7e980a1c3e05fb430dba8d257994818ce535c31848469e264e7
2A7A7A9D  2a7a7a9d286a58219e6d191af9c61b26d2fc7021208296f35a48f2e9db7b8a16
88407440  88407440a44a5719548df509c7e260206429dbd07264029187eb84ef5a6c6bcd
```

For the QR scan, one of these must be taken through the whole run (auction, verified Sold, Exported) on `preprod-demo`;
the old fully exported lot `33883bd1…7c80` is on `preprod-dev` only. Do not use a lot you want to keep for the finale
in a rehearsal: a lot can be sold only once.

### Roles on stage: the `preprod-demo` deployment (Gana)

`preprod-demo` is a **hybrid** registry: the **Estate, Factory and Broker** keys are the dev wallets (the CLI signs for them, so the lots are prepared offline of the stage), and the **Auction house (auctioneer) and Exporter** keys are two **Lace accounts**, the only ones that sign live. So on stage:

- Sold is signed by the Lace account registered as **Auction house**; Exported by the Lace account registered as **Exporter**. In Lace switch account, then press "Connect Lace" again in the app; the app says "not a registered role" if the wrong account is connected.
- Each of those two Lace accounts needs **at least 10 tADA** from the Preprod faucet **and a separate 5 tADA collateral UTxO** (Lace Settings, Collateral, or send yourself 5 tADA) plus the rest as a second UTxO. Check before the day: `npm run cardano:check-address -- --auctioneer <address> --exporter <address>` (read only, public addresses only).
- The five prepared lots come from `npm run cardano:demo-lots` (see `docs/CARDANO-CHECKLIST.md`, "Demo deployment").
- **The lot `33883bd1…` for the QR scan lives on `preprod-dev`, a different deployment, so it does NOT open under `TEATRAIL_DEPLOYMENT=preprod-demo`.** The Exported lot for the scan page is the one taken through the full run (auction, verified Sold, Exported) on `preprod-demo`.

## Before (the evening before, or at least 1 hour before)

1. **Laptop, internet on.** In WSL: `cd ~/blockweave && git pull`, then `cd app && npm install && npm run build`.
   The build downloads the fonts, so it needs internet.
2. **Bidder service.** `cd contracts/midnight && npm run service` and leave it running. Wait for
   `Bidder service on http://127.0.0.1:8787` and `MIDNIGHT_AUCTIONEER_PK=a092296a…` (2-6 min from saved state).
   `npm run doctor` if in doubt.
3. **App settings** in `app/.env.local`:
   `NEXT_PUBLIC_DATA_SOURCE=chain`, `TEATRAIL_DEPLOYMENT=preprod-demo`, `BLOCKFROST_PROJECT_ID=…`,
   `NEXT_PUBLIC_MIDNIGHT=service`, `MIDNIGHT_AUCTIONEER_PK=a092296a50fd3bad2271d3db140f4dc85c62d4a1af60d36ea302bdca2949b490`.
   Then `npm start` (after the build) and open http://localhost:3000. The top bar must say
   **Cardano Preprod · Midnight Preview**.
4. **Stage the auction** for the lot you will sell (in a second WSL terminal):

   | For | Command | What is left to do live |
   |---|---|---|
   | Finale | `npm run stage -- --lot <lot> --to reveal --start 1500` | one **Lower price** click → Bidder B wins at 1,450 (1-2 min) |
   | Video | `npm run stage -- --lot <lot> --to bidding` | start the reveal, lower, write Sold (cut the waits in editing) |
   | Rehearsing the Sold step only | `npm run stage -- --lot <lot> --to closed` | write Sold |

   If it stops (indexer hiccup), run the same command again: it carries on. It ends by printing "what the world
   sees": keep that terminal visible, it is our privacy proof.
5. **Wallets** (Gana): Lace open with the auctioneer and exporter keys ready, on Preprod, with test ADA.
6. **Phones:** the QR code holds the address of the page it is shown on, so a QR shown from `localhost` will not open
   on a judge's phone. Show it from the **public read-only copy** of the app (see below), on a slide or printed.

## The public read-only copy (needed for the QR scan)

A copy of the app on a public address (for example Vercel), in chain mode with `BLOCKFROST_PROJECT_ID` set as a
server-side variable and `deployments/` included. It only reads, so it needs no wallet, no bidder service and no
Midnight settings. The lot page reads Cardano through Blockfrost, and its Midnight record link reads Midnight
Preview's public indexer, so both should work there; check them once on a phone. The live auction and the Sold step
still run on the laptop. Owner: Fikry, with Gana for the Cardano settings.

## Live order (about 3 minutes)

1. **Hook (20 s).** Judges scan the QR: the full journey of a real lot, estate to export, on their own phones.
2. **Passport (30 s).** Lots page → the lot at Brokered: three signed steps (Harvested, Processed, Brokered), each by a different registered key.
3. **Sealed auction (60-90 s).** Auction page: "what the world sees" panel shows 3 sealed bids as hashes, amounts
   hidden. Click **Lower price**. While Midnight proves it (~1 min), explain: the first sealed bid that meets the
   price proves it and wins at its own amount, and nobody else reveals anything. **Bidder B wins at 1,450.**
4. **Hand-off to Cardano (30 s).** As the auctioneer: **Write result to Cardano passport**, sign in Lace. Say that the
   server first checked the result on Midnight's public ledger, including that it was our auctioneer's auction.
5. **Close (20 s).** Lot page: Sold by sealed-bid auction, **Check the public record on Midnight** link. The losing
   bids, 1,300 and 1,380, are nowhere.

## If something goes wrong

| Problem | What to do |
|---|---|
| A Midnight step is still running after 3 min | Keep talking; play the recorded clip of the same step from the video |
| The service shows `WebSocket is not connected` / `Normal Closure` lines | Harmless (idle reconnects). Carry on |
| Midnight Preview is down | Show the recorded auction; record the sale by hand. It goes on chain with the `demo-manual:` label, and we say so |
| Blockfrost / Cardano Preprod is down | Switch to mock data (`NEXT_PUBLIC_DATA_SOURCE=mock`, rebuild): same screens, labelled "Specimen data" |
| Wallet will not connect | Show the Cardano evidence pages (Cardanoscan links in `docs/evidence/README.md`) |

## Shots to record for the video (10-11 Dec)

- The QR scan on a phone, then the lot page.
- The staged auction's terminal output ("what the world sees") next to the Auction page.
- Start reveal → lower → winner, the waits cut.
- Write Sold → Lace sign → the passport showing Sold, then the Midnight record link opened.
- One wrong transaction refused (Gana: the factory trying to mint, or the broker signing the factory's step).
