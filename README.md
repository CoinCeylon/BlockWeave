# TeaTrail

**Every lot of Ceylon tea, verified.** Team Yaali · Project BlockWeave · UniHack 2026 · Theme: Blockchain for Real-World Adoption

TeaTrail gives each lot of Ceylon tea a tamper-proof **digital passport on Cardano**, from estate to export. Lots
are sold through a **sealed-bid auction on Midnight**, so buyers can trust where the tea came from and bidders
never see each other's prices.

> **▶ [Watch the demo video (about 4 min)](https://youtu.be/kUDdAJ1WeIY)**
>
> **Live link:** we are still setting up hosting, so a public live link is not available yet. Until then, the app runs
> on your own machine in about 5 minutes on demo data, with no wallet and no keys: see
> [Quick start for judges](#quick-start-for-judges).

> **Status (14 Dec 2026).** Both halves work on public test networks. **Cardano Preprod:** a lot has been minted
> and moved through all five stages by five different registered keys, the contract refuses wrong transactions, and the
> app reads real lots and records steps through a connected wallet. **Midnight Preview:** sealed-bid auctions run from
> the app's Auction page; only hashes of the bids go on chain, and losing bids are never revealed. Before the server
> writes a **Sold** step from an auction, it checks the result against Midnight's public ledger. **Real Lace run (12
> Dec):** lots `88407440` and `3DAE1682` were sold by live Midnight auctions and exported, with Sold and Exported signed
> in Lace; `cardano:verify` prints VERIFIED for both. Evidence:
> [Cardano checklist](docs/CARDANO-CHECKLIST.md), [Cardano evidence](docs/evidence/README.md), [Midnight evidence](docs/evidence/MIDNIGHT.md),
> [test report](docs/CARDANO-TEST-REPORT.md),
> [demo runbook](docs/DEMO-RUNBOOK.md).

---

## Demo video

**▶ [Watch the demo video (about 4 min)](https://youtu.be/kUDdAJ1WeIY)**: a real lot on Cardano Preprod with its Midnight auction
record, then every feature of the app on demo data.

## Key features

- **A passport for every lot, on Cardano.** The estate mints one unique token per lot. Its origin details (estate,
  region, grade, weight, harvest date) can never change.
- **Each step signed by its own party.** Factory, broker, auction house and exporter each sign their step with a
  registered key. The contract refuses the wrong party or the wrong order, and an exported lot is frozen for good.
- **No passwords.** Each party signs in with its own Lace wallet, and the contract only accepts the registered key for
  each role. In demo mode, pick a role from "Acting as" and try everything.
- **Sealed-bid auction, on Midnight.** Bids go on chain only as hashes. A zero-knowledge proof checks each bid meets the
  reserve. Only the winner and the winning price are revealed; losing bids never are.
- **Verified hand-off.** Before writing Sold to Cardano, the server checks on Midnight's public ledger that the auction
  closed, is for this lot, and was run by our auctioneer key.
- **QR passport** anyone can scan to see the full journey, plus an optional **one-time pack registration** code inside
  each pack that flags copied codes ([docs/PACK-REGISTRATION.md](docs/PACK-REGISTRATION.md)).
- **Proven on public test networks.** On 12 Dec, lots `88407440` and `3DAE1682` went through the whole journey, signed
  with a real Lace wallet and verified on chain ([docs/evidence](docs/evidence/README.md)).

## Who it's for

| User | What they get |
|---|---|
| Estates and smallholders | Proof of origin that earns premium prices |
| Exporters | A traceability certificate per lot, ready for EU Geographical Indication (GI) checks |
| Auction buyers | A fair auction that doesn't leak their pricing strategy |
| Consumers abroad | Scan the QR code on the pack and see the real journey |

## How it's sustained

- Exporters pay a **small fee per certified lot**. They earn it back through premium pricing for verified Ceylon tea.
- Later, we license it to industry bodies (Sri Lanka Tea Board, Colombo Tea Traders' Association) as GI traceability infrastructure.

## Where blockchain and privacy add value

| Need | Why a normal database isn't enough | Chain |
|---|---|---|
| Buyers abroad must trust the record | Whoever runs a database can edit history. A blockchain record can't be quietly changed. | Cardano |
| Many independent parties write to one record | No single company has to be trusted to run it | Cardano |
| Bids must stay secret but provably fair | Zero-knowledge proofs prove the auction was fair without exposing bids | Midnight |

---

## Repo layout

```
contracts/
  cardano/    Aiken: LotTracker (mint + spend, role- and order-checked)   → Person A
  midnight/   Compact: sealed-bid auction + bidder service + CLIs         → Person B
app/          Next.js web app: estate, checkpoint, auction, scan pages     → Person C
  src/lib/cardano/   transaction builders, chain reader, wallet flow       → Person A
  src/lib/midnight/  sale verifier (reads the auction's public ledger)     → Person B
  scripts/cardano/   CLIs: fund, mint, advance, verify, negative proofs    → Person A
deployments/  Public manifests (policy id, script address, role keys)
docs/         Team plan, Cardano checklist, test report, evidence
```

## Run it

### Quick start for judges

You need **Node.js 22** (20.9 or newer works), **npm** and **git**. No wallet, keys or blockchain access: the app runs on
demo data with the same screens and contract rules. Type one line at a time (this also works in Windows PowerShell):

```bash
git clone https://github.com/CoinCeylon/BlockWeave.git
cd BlockWeave/app
npm install
npm run dev
```

Open http://localhost:3000. Then try the journey:

1. Pick **Estate** under "Acting as" and issue a lot passport on the **Estate** page.
2. On **Checkpoint**, try signing the next step as the wrong party (refused), then as the right one.
3. On **Auction**, open a sealed-bid auction as the auction house, place bids as the bidders, lower the price and see
   the winner. Losing bids stay hidden.
4. Write the result to the passport, sign Exported as the exporter, and open the lot's passport and QR.

Offline tests, in `app/`, need no network and no keys: `npm run test:cardano` (473 pass), `npm run test:packs`
(40 pass). Results as of 14 Dec 2026; the Midnight tests below also need the Compact toolchain 0.36.1.

### Everything else

```bash
# Web app (mock data, no wallet needed)
cd app && npm install && npm run dev        # http://localhost:3000

# Cardano contracts (needs Aiken v1.1.24)
cd contracts/cardano && aiken check         # 109 checks (schema v1 and v2)

# Cardano off-chain code: offline tests (real validator, throwaway wallets) and the generated report
cd app && npm run test:cardano              # no network, no keys
cd app && npm run cardano:report            # rewrites docs/CARDANO-TEST-REPORT.md from a real run

# Midnight contract: simulator tests (compiled circuits, no network)
cd contracts/midnight && npm install && npm run compile && npm test && npm run test:service
cd app && npm run test:midnight             # Auction page calls → service → verified sale
```

`test:midnight` imports the bidder service from `contracts/midnight`, so run the line above it first (once). For the
tests alone, `npm run compile:fast` is enough there; the full `npm run compile` adds the proving keys that real
auctions need. If that folder isn't set up, `test:midnight` stops before running and says what to do.

Copy `.env.example` to `app/.env.local` for chain settings.

### Real Cardano data (Preprod)

Set `NEXT_PUBLIC_DATA_SOURCE=chain` and `BLOCKFROST_PROJECT_ID` (a free **Preprod** key) in `app/.env.local`, restart
`npm run dev`, and the same screens show real lots. The key stays on the server and is never sent to the browser.
Read-only commands that need no wallet: `npm run cardano:lots`, `npm run cardano:verify -- --lot <name>`.
To record steps from the browser, connect a wallet whose key is one of the five registered roles
(setup in the [checklist](docs/CARDANO-CHECKLIST.md), section "D7b"). Never put a seed phrase or key in the repo.

### The demo deployment (`preprod-demo`)

The team demo runs on **`deployments/preprod-demo.json`**, a *hybrid* registry: the Estate, Factory and Broker keys are
dev wallets (the CLI signs for them, so the lots are prepared before the stage) and the Auction house and Exporter keys
are two Lace accounts, the only ones that sign live (Sold and Exported). Five lots were prepared to **Brokered** on it; `88407440` and `3DAE1682` are now Exported.

```bash
# set TEATRAIL_DEPLOYMENT=preprod-demo (and NEXT_PUBLIC_DATA_SOURCE=chain) in app/.env.local, then
cd app && npm run cardano:check-address -- --auctioneer <addr> --exporter <addr>   # are the Lace accounts ready? (read only)
cd app && npm run cardano:demo-lots -- --dry-run                                    # plan: 5 lots to Brokered, nothing signed
```

Every Cardano CLI follows `TEATRAIL_DEPLOYMENT` and refuses to act for a role whose key is not a dev wallet in that
deployment. Setup, ADA needs and role switching: [checklist](docs/CARDANO-CHECKLIST.md) and the [demo runbook](docs/DEMO-RUNBOOK.md).
**Schema v2** (grams, grade at the factory, evidence commitments) is on `main` as an additive server and CLI path with its
own deployment (`preprod-v2-dev`); the team demo stays on v1, and v2 has no screens yet ([notes](docs/SCHEMA-V2-MVP.md)).

### Real Midnight auctions (Preview)

The Lace wallet can't pay Midnight fees yet ([lace#2274](https://github.com/input-output-hk/lace/issues/2274)), so
auctions run through a small **bidder service** on the demo laptop that holds a funded Midnight wallet:

```bash
cd contracts/midnight && npm run service    # first sync ~2-6 min; prints MIDNIGHT_AUCTIONEER_PK=...
```

Then add to `app/.env.local`: `NEXT_PUBLIC_MIDNIGHT=service` and the printed `MIDNIGHT_AUCTIONEER_PK` (see
`.env.example`), and restart `npm run dev`. Each auction step takes about a minute (zero-knowledge proof + a block).
`npm run stage -- --lot <lot> --to bidding` gets an auction ready before a demo; `npm run status` prints the public
state of an auction, which is all anyone can see. Setup from scratch: [contracts/midnight/README.md](contracts/midnight/README.md).

## Demo script (what the judges see)

1. **Estate** mints a lot passport. Switching to the factory and trying to mint gets rejected.
2. **Factory → Broker** add checkpoints. A broker trying to sign the factory step gets rejected by the contract.
3. **Auctioneer** opens a sealed-bid auction on Midnight. Three bidders bid, and only hashes appear on chain.
4. Reveal: the price counts down and the highest sealed bid proves it and wins, at its own price. Losing bids are never shown.
5. The result is written to the Cardano passport as **Sold**, after the server has checked it against Midnight's
   public ledger. The **exporter** ships.
6. Scan the QR and see the full, unchangeable journey, with a link to the auction's public record on Midnight.

If Midnight is down, the auctioneer can still type the sale in by hand. It is stored with a `demo-manual:` label
that shows on chain and on the lot page, so it never passes for an auction result. Step-by-step: [demo runbook](docs/DEMO-RUNBOOK.md).

## Architecture

```mermaid
flowchart LR
  UI[TeaTrail web app<br/>Next.js] -- server builds tx, Lace signs --> LT[LotTracker<br/>Aiken, Cardano Preprod]
  UI -- read history via Blockfrost --> LT
  UI -- auction steps --> SVC[Bidder service<br/>demo laptop, Midnight.js]
  SVC -- sealed bids + ZK proofs --> AU[Sealed-bid auction<br/>Compact, Midnight Preview]
  AU -- public ledger: winner + price --> VER[Sale verifier<br/>app server]
  VER -- verified Sold checkpoint --> LT
```

The app carries the Midnight result to Cardano. That link is app-mediated for the hackathon, not a trustless
bridge, but the server checks five things on Midnight's public ledger before it builds the **Sold** transaction:
the auction is closed with a sale, it is for this lot, the winner and the price match, and it was run by **our**
auctioneer key (the contract code is public, so anyone could deploy a copy and pick their own winner). For Cardano writes the **server builds** the transaction (it holds the contract and the
Blockfrost key), the **wallet signs** it, and the server submits only what it prepared itself, so the browser holds
no key and no chain code.

## Honest limits

- **Who sees the bids.** In the demo, the bidder service on our laptop holds every demo bidder's key, so it sees
  their bid amounts. The chain only ever holds hashes, the winner and the winning price. In production each bidder
  would run the same code in their own wallet; that needs Lace to pay Midnight fees (lace#2274).
- Midnight runs on **Preview**, Cardano on **Preprod**: both public test networks, not mainnet.
- Blockfrost is closing: Cardano Preprod access ends on 30 Dec 2026, after the finale. The next step is Demeter or
  Koios; Midnight Preview does not use Blockfrost.
- Sold and Exported have been signed from real Lace on two `preprod-demo` lots (12 Dec): Kavishan signed with Gana's two
  registered accounts on Gana's laptop, with the app and bidder service on Kavishan's laptop (local port forward).
- The role registry is fixed per deployment (a different registry means a different policy id and script address).
- Contract rules proven on chain so far: all five stages in order by the right keys, and wrong transactions refused at Harvested and Exported (the other stages are proven offline against the same compiled validator). The same holds for schema v2: a full v2 journey and negative proofs at Harvested and Exported on Preprod; the other stages are proven offline.

## Rules

- **Testnets only.** Never commit seed phrases, private keys or API keys. `.env*` is git-ignored.
- Licence: [Apache 2.0](LICENSE).
