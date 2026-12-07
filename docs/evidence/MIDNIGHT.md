# Evidence: sealed-bid auctions on Midnight Preview

Two complete auctions have run on **Midnight Preview** (a public test network). In both, three sealed bids went on
chain as hashes only, the highest one won at its own price, and the two losing amounts appear nowhere in the public
state. Contract: `contracts/midnight/src/sealed_auction.compact` (Compact 0.36.1, ledger 9).

## The auctions

| | 27 Nov 2026 (CLI) | 4 Dec 2026 (bidder service, as the app runs it) |
|---|---|---|
| Contract address | `d9dc9e28392fb945c40fd0090cae37fc8df89fef609c5c9f5655baf668e6af99` | `beeb2ddb04b4d1baa66c09b2dad6c61b7834233bfd036df2b39e137f52a3618a` |
| Lot (random test lot) | `8188e3fa…b03f` | `457159bc…8777` |
| Reserve | 1,200 LKR/kg | 1,200 LKR/kg |
| Sealed bids (known only to the bidders) | A 1,300 · B 1,450 · C 1,380 | A 1,300 · B 1,450 · C 1,380 |
| Reveal | 1,600 → 1,550 → 1,500 → 1,450 | 1,500 → 1,450 |
| Winner | Bidder B at 1,450 (`718dd459…`) | Bidder B at 1,450 (`234bb0d1…`), claimed automatically |
| Auctioneer key | random per auction (old CLI) | `a092296a…b490`, the fixed key the server's sale verifier trusts |
| Public record | [`cli/deployments/d9dc9e28….json`](../../contracts/midnight/cli/deployments/) | [`cli/deployments/beeb2ddb….json`](../../contracts/midnight/cli/deployments/) |

Both files hold public facts only: address, lot, reserve, winner key and price (the 4 Dec one also maps bidder keys
to the demo names).

## What anyone can see

This is the whole public state of a closed auction, as `npm run status` prints it from the indexer:

```
phase: CLOSED   reservePrice: 1200   bidCount: 3
sealedBids: 3 × { bidder: <key>, commitment: <hash> }
threshold: 1450   winner: <Bidder B's key>   winningPrice: 1450
```

The losing amounts, 1,300 and 1,380, are not in it. They were checked for in the public state after both runs.

## Rules the contract enforced on chain (27 Nov)

All three were refused: a bid below the reserve, a bidder trying to run the reveal, and a lower bidder trying to
claim the win.

## Check it yourself

- **From the app:** with the app running, open `/api/midnight/auction/<contract address>`. The server reads the
  auction straight from Midnight Preview's public indexer (no wallet) and shows phase, lot, auctioneer, winner and
  price. A lot sold this way links there from its passport page.
- **From the command line:** `cd contracts/midnight && npm run status -- <contract address>`.
- **Offline, every time:** `npm test` and `npm run test:service` in `contracts/midnight`, and `npm run test:midnight`
  in `app/`, run the compiled circuits on the simulator. One test checks that no losing amount reaches
  the public state, the circuit outputs or the public transcript (and was confirmed to fail when one does); another shows the server refusing a sale from a copy
  of the contract run by someone else.

## Limits

- Preview is a test network; the bidder service on the demo laptop holds the demo bidders' keys and sees their bids
  (see "Honest limits" in the [README](../../README.md)).
- These two runs used random test lots. The run on a real Cardano lot, ending in a verified **Sold** step, is the
  next evidence to add here.
