# Full demo flow: script for the recorded run

What the recorded run shows, in order, with what is said and what must be on screen. About 6 minutes.
Written 10 Dec 2026. This is the script for a screen-recorded run of the app; the live-stage order is in `DEMO-RUNBOOK.md`.

## Honest framing (said once, at the start, and written on the title card)

- **Part A is the real thing:** the app reads real lots from Cardano Preprod (deployment `preprod-demo`, five lots at
  Brokered, all signed on chain). Nothing in Part A is simulated except the test wallet in A4, which only shows the signing request and
  declines it, so no transaction is sent.
- **Part B is the specimen (mock) mode:** the same screens and the same contract rules, with no wallet and no network, so
  every feature can be walked through end to end. The Sold and Exported signatures on real Preprod, and the sealed
  auction on real Midnight, need the Lace accounts and the bidder service (see the runbook); they are not part of this recording.

## Part A: real data (app on `preprod-demo`, chain mode)

| # | Screen | Do | Say | Must be visible |
|---|---|---|---|---|
| A1 | Home `/` | Land on the page, point at the counter | "Five real lots on the register, read live from Cardano Preprod." | "Cardano Preprod · Live chain data", Nº 0005 |
| A2 | Home | Paste lot `f99eb295…d43d`, Check passport | "Anyone can check a lot with no account." | Passport page opens |
| A3 | Passport `/lot/f99eb295…` | Scroll the endorsements | "Three signed steps, each by a different registered key. Sold and Exported are still waiting." | History checks out, 3 of 5, tx links, MRZ line |
| A4 | Estate `/estate` | Connect the test wallet (estate address), press Mint | "The server builds the transaction, the wallet shows what it signs. Here the wallet declines." | Build, Approve in wallet, "Nothing was sent" |
| A5 | Checkpoint `/checkpoint` | Pick lots in the list | "Each lot has a short code. The next step is Sold, and only the auction house may sign it." | Lot codes, "signed by the auction house" |
| A6 | Auction `/auction` | Open the lot list | "Lots appear here once the broker has signed. The auction itself runs on Midnight." | Lot codes in the dropdown, "What the world sees" |

## Part B: the full journey (specimen mode, every feature)

| # | Screen | Do (who) | Say | Must be visible |
|---|---|---|---|---|
| B1 | Home | Choose "Viewing as: Estate" | "Five parties, one rule each." | Party picker |
| B2 | Estate | Mint a lot: Dimbula, BOPF, 800 kg (Estate) | "Minting creates one unique token. Origin cannot change afterwards." | Passport preview, lot appears at Harvested |
| B3 | Checkpoint | Switch to Factory, sign Processed | "The factory signs the next step." | Stage bar moves to Processed |
| B4 | Checkpoint | Switch to Broker, sign Brokered | "Then the broker." | Brokered |
| B5 | Checkpoint | **Wrong party:** try the next step as the Estate | "The contract refuses a wrong signer; nobody can skip or reorder." | Refusal message |
| B6 | Auction | Switch to Auction house, open the auction with reserve 1,200 | "The auction house opens bidding." | Phase Bidding |
| B7 | Auction | **Below-reserve bid** of 1,000 as a bidder | "A zero-knowledge check rejects a bid under the reserve." | "ZK check failed" message |
| B8 | Auction | Bids: Bidder A 1,300, Bidder B 1,450, Bidder C 1,380 | "Three sealed bids: only hashes are public, never the amounts." | Public panel shows hashes, "Never revealed" list |
| B9 | Auction | Auction house starts the reveal at 1,600, lowers to 1,550, 1,500, 1,450 | "The price falls. The first sealed bid that meets it wins, at its own amount." | Threshold falling, Bidder B wins at 1,450 |
| B10 | Auction / Checkpoint | Write the result as the Sold step | "The winner and price go into the Cardano passport." | Stage Sold, sale line |
| B11 | Checkpoint | Switch to Exporter, sign Exported | "The exporter closes the journey." | Stage Exported, five of five |
| B12 | Passport | Open the finished passport | "A buyer abroad scans this and sees every step, and the winning price, but no losing bid." | Full history, Sold by auction, QR code, MRZ line |

## Close (10 s)

"One lot, five signatures, on Cardano; the auction's losing bids never leave Midnight. Testnets only."

## What the recording does NOT show (stated in the video notes, not hidden)

- A real Lace signature for Sold or Exported on `preprod-demo`.
- A live Midnight Preview auction (needs the bidder service and funded wallet).
- The lot of record for the QR scan on a phone (needs the public read-only copy).
