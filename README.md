# TeaTrail

**Every lot of Ceylon tea, verified.** Team BlockWeave · UniHack 2026 · Theme: Blockchain for Real-World Adoption

TeaTrail gives each lot of Ceylon tea a tamper-proof **digital passport on Cardano**, from estate to export. Lots
are sold through a **sealed-bid auction on Midnight**, so buyers can trust where the tea came from and bidders
never see each other's prices.

> **Status (3 Dec 2026).** The Cardano half is built and proven on Preprod: a lot has been minted and moved through
> all five stages by five different registered keys, the contract refuses wrong transactions, and the app can read
> real lots and record steps through a connected wallet. The Midnight auction is **not connected yet**, so the Sold
> step is recorded by hand and labelled as such. A real Lace-wallet run is still to do. Details and evidence:
> [Cardano checklist](docs/CARDANO-CHECKLIST.md), [evidence](docs/evidence/README.md), [test report](docs/CARDANO-TEST-REPORT.md).

---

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
  midnight/   Compact: sealed-bid auction (draft, not compiled yet)       → Person B
app/          Next.js web app: estate, checkpoint, auction, scan pages     → Person C
  src/lib/cardano/   transaction builders, chain reader, wallet flow       → Person A
  scripts/cardano/   CLIs: fund, mint, advance, verify, negative proofs    → Person A
deployments/  Public manifests (policy id, script address, role keys)
docs/         Team plan, Cardano checklist, test report, evidence
```

## Run it

```bash
# Web app (mock data, no wallet needed)
cd app && npm install && npm run dev        # http://localhost:3000

# Cardano contracts (needs Aiken v1.1.24)
cd contracts/cardano && aiken check         # 12 tests

# Cardano off-chain code: offline tests (real validator, throwaway wallets) and the generated report
cd app && npm run test:cardano              # no network, no keys
cd app && npm run cardano:report            # rewrites docs/CARDANO-TEST-REPORT.md from a real run

# Midnight contract: see contracts/midnight/README.md
```

Copy `.env.example` to `app/.env.local` for chain settings.

### Real Cardano data (Preprod)

Set `NEXT_PUBLIC_DATA_SOURCE=chain` and `BLOCKFROST_PROJECT_ID` (a free **Preprod** key) in `app/.env.local`, restart
`npm run dev`, and the same screens show real lots. The key stays on the server and is never sent to the browser.
Read-only commands that need no wallet: `npm run cardano:lots`, `npm run cardano:verify -- --lot <name>`.
To record steps from the browser, connect a wallet whose key is one of the five registered roles
(setup in the [checklist](docs/CARDANO-CHECKLIST.md), section "D7b"). Never put a seed phrase or key in the repo.

## Demo script (what the judges see)

1. **Estate** mints a lot passport. Switching to the factory and trying to mint gets rejected.
2. **Factory → Broker** add checkpoints. A broker trying to sign the factory step gets rejected by the contract.
3. **Auctioneer** opens a sealed-bid auction. Three bidders bid, and only hashes appear on chain.
4. Reveal: the threshold counts down and the highest sealed bid proves it and wins. Losing bids are never shown.
5. The result is written to the Cardano passport as **Sold**. The **exporter** ships.
   *Until the Midnight module is connected, the sale is typed in by the auctioneer and stored with a `demo-manual:`
   label that shows on chain and on the lot page. It never passes for an auction result.*
6. Scan the QR and see the full, unchangeable journey.

## Architecture

```mermaid
flowchart LR
  UI[TeaTrail web app<br/>Next.js] -- Mesh SDK + Lace --> LT[LotTracker<br/>Aiken, Cardano Preprod]
  UI -- Midnight.js + Lace --> AU[Sealed-bid auction<br/>Compact, Midnight Preprod]
  AU -- winner + price --> UI
  UI -- Sold checkpoint --> LT
  UI -- read history via Blockfrost --> LT
```

The app reads the Midnight result and writes it to Cardano. That link is app-mediated for the hackathon,
not a trustless bridge. For Cardano writes the **server builds** the transaction (it holds the contract and the
Blockfrost key), the **wallet signs** it, and the server submits only what it prepared itself, so the browser holds
no key and no chain code.

## Honest limits

- The Midnight auction is a draft that has not been compiled, so no real auction result reaches the passport yet.
- No real Lace wallet run yet; the wallet flow is tested offline against a throwaway signer that returns what CIP-30 returns.
- The role registry is fixed per deployment (a different registry means a different policy id and script address).
- Contract rules proven on chain so far: all five stages in order by the right keys, and wrong transactions refused at Harvested and Exported (the other stages are proven offline against the same compiled validator).

## Rules

- **Testnets only.** Never commit seed phrases, private keys or API keys. `.env*` is git-ignored.
- Licence: [Apache 2.0](LICENSE).
