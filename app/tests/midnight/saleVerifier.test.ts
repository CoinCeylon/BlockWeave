// Offline test for the Midnight SaleVerifier. Runs real auctions through the COMPILED sealed_auction
// circuits (in-memory simulator, no network), decodes the resulting public ledger exactly as the
// server does, and checks every rule. Run from app/: npx tsx --test tests/midnight/saleVerifier.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createCircuitContext, createConstructorContext, sampleContractAddress } from "@midnight-ntwrk/compact-runtime";
import { Contract, ledger, Phase } from "../../src/lib/midnight/generated/index.js";
import { PREVIEW_INDEXER, checkSale, createMidnightSaleVerifier, midnightVerifierConfigFromEnv, viewFromLedger } from "../../src/lib/midnight/saleVerifier";

type Party = { secretKey: Uint8Array; bidAmount: bigint; bidSalt: Uint8Array };
const witnesses = {
  localSk: ({ privateState }: { privateState: Party }) => [privateState, privateState.secretKey],
  bidAmount: ({ privateState }: { privateState: Party }) => [privateState, privateState.bidAmount],
  bidSalt: ({ privateState }: { privateState: Party }) => [privateState, privateState.bidSalt],
};
const party = (bidAmount = 0n): Party => ({ secretKey: new Uint8Array(randomBytes(32)), bidAmount, bidSalt: new Uint8Array(randomBytes(32)) });
const COIN_PK = "0".repeat(64);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** Runs an auction for `lot` with `auctioneer`; returns the decoded public view. */
async function runAuction(lot: Uint8Array, auctioneer: Party, opts: { sell: boolean; stopAt?: "REVEAL" } = { sell: true }) {
  const contract = new Contract(witnesses as never);
  const address = sampleContractAddress();
  let state = (await contract.initialState(createConstructorContext(auctioneer, COIN_PK) as never, lot, 1200n)).currentContractState.data;
  const call = async (circuit: string, who: Party, ...args: unknown[]) => {
    const ctx = createCircuitContext({ circuitId: circuit, contractAddress: address, coinPublicKeyOrZswapState: COIN_PK, contractState: state, privateState: who } as never);
    const res = await (contract.circuits as never as Record<string, (...a: unknown[]) => Promise<any>>)[circuit](ctx, ...args);
    state = res.context.callContext.currentQueryContext.state;
  };
  const a = party(1300n), b = party(1450n), c = party(1380n);
  for (const p of [a, b, c]) await call("placeBid", p);
  if (opts.sell) {
    await call("startReveal", auctioneer, 1600n);
    if (opts.stopAt !== "REVEAL") {
      for (const p of [1550n, 1500n, 1450n]) await call("lowerThreshold", auctioneer, p);
      await call("claimWin", b);
    }
  } else {
    await call("startReveal", auctioneer, 1200n);
    await call("closeNoSale", auctioneer);
  }
  return viewFromLedger(ledger(state), Phase as never);
}

const LOT = new Uint8Array(randomBytes(32));
const lotName = hex(LOT);
const auctioneer = party();
const ADDR = "d9dc9e28392fb945c40fd0090cae37fc8df89fef609c5c9f5655baf668e6af99";

test("a real closed auction decodes to the view the verifier checks", async () => {
  const v = await runAuction(LOT, auctioneer);
  assert.equal(v.phase, "CLOSED");
  assert.equal(v.lotId, lotName);
  assert.equal(v.winningPrice, 1450n);
  assert.match(v.winner, /^[0-9a-f]{64}$/);
  assert.match(v.auctioneer, /^[0-9a-f]{64}$/);
});

test("verifier: the genuine sale passes; every mismatch is refused with a short reason", async () => {
  const v = await runAuction(LOT, auctioneer);
  const sale = { winner: v.winner, priceLkr: 1450, auctionId: ADDR };
  const ours = v.auctioneer;
  const verify = createMidnightSaleVerifier({ indexer: "x", indexerWS: "x", auctioneerPk: ours }, async (addr) => (addr === ADDR ? v : null));

  assert.deepEqual(await verify(sale, lotName), { ok: true });
  assert.deepEqual(await verify({ ...sale, priceLkr: 1449 }, lotName), { ok: false, reason: "Price does not match the auction" });
  assert.deepEqual(await verify({ ...sale, winner: "ab".repeat(32) }, lotName), { ok: false, reason: "Winner does not match the auction" });
  assert.deepEqual(await verify(sale, "cd".repeat(32)), { ok: false, reason: "Auction is for a different lot" });
  assert.deepEqual(await verify({ ...sale, auctionId: "ef".repeat(32) }, lotName), { ok: false, reason: "Auction not found on Midnight" });
  assert.deepEqual(await verify({ ...sale, auctionId: "auction-1" }, lotName), { ok: false, reason: "Auction id is not a Midnight contract address" });
  // upper-case hex from a form is accepted
  assert.deepEqual(await verify({ ...sale, winner: sale.winner.toUpperCase() }, lotName.toUpperCase()), { ok: true });
});

test("verifier: a copy of the contract run by someone else is refused, even for the same lot and winner", async () => {
  const ours = (await runAuction(LOT, auctioneer)).auctioneer;
  const forged = await runAuction(LOT, party()); // same public code, same lot, different auctioneer
  const r = checkSale(forged, { winner: forged.winner, priceLkr: 1450, auctionId: ADDR }, lotName, ours);
  assert.deepEqual(r, { ok: false, reason: "Auction was not run by TeaTrail" });
});

test("verifier: an open auction and a no-sale close are refused", async () => {
  const open = await runAuction(LOT, auctioneer, { sell: true, stopAt: "REVEAL" });
  assert.equal(open.phase, "REVEAL");
  assert.deepEqual(checkSale(open, { winner: open.winner, priceLkr: 1450, auctionId: ADDR }, lotName, open.auctioneer), { ok: false, reason: "Auction is still open" });
  const none = await runAuction(LOT, auctioneer, { sell: false });
  assert.equal(none.phase, "CLOSED");
  assert.deepEqual(checkSale(none, { winner: none.winner, priceLkr: 1, auctionId: ADDR }, lotName, none.auctioneer), { ok: false, reason: "Auction closed with no sale" });
});

test("verifier: an unreachable indexer throws (chainTx turns it into 'could not be reached')", async () => {
  const verify = createMidnightSaleVerifier({ indexer: "x", indexerWS: "x", auctioneerPk: "00".repeat(32) }, async () => { throw new Error("indexer down"); });
  await assert.rejects(verify({ winner: "ab".repeat(32), priceLkr: 1, auctionId: ADDR }, lotName), /indexer down/);
});

test("config: a malformed auctioneer key is refused at startup", () => {
  assert.throws(() => createMidnightSaleVerifier({ indexer: "x", indexerWS: "x", auctioneerPk: "nope" }), /64 hex/);
});

test("config from env: off without MIDNIGHT_AUCTIONEER_PK, Preview by default, overrides and bad keys", () => {
  const pk = "A092296A50FD3BAD2271D3DB140F4DC85C62D4A1AF60D36EA302BDCA2949B490";
  assert.equal(midnightVerifierConfigFromEnv({}), null);
  assert.equal(midnightVerifierConfigFromEnv({ MIDNIGHT_AUCTIONEER_PK: "  " }), null);
  assert.deepEqual(midnightVerifierConfigFromEnv({ MIDNIGHT_AUCTIONEER_PK: ` ${pk} ` }), { ...PREVIEW_INDEXER, auctioneerPk: pk.toLowerCase() });
  assert.deepEqual(
    midnightVerifierConfigFromEnv({ MIDNIGHT_AUCTIONEER_PK: pk, MIDNIGHT_INDEXER: "http://i", MIDNIGHT_INDEXER_WS: "ws://i" }),
    { indexer: "http://i", indexerWS: "ws://i", auctioneerPk: pk.toLowerCase() },
  );
  assert.throws(() => midnightVerifierConfigFromEnv({ MIDNIGHT_AUCTIONEER_PK: "a092296a" }), /64 hex/);
  assert.equal(typeof createMidnightSaleVerifier(midnightVerifierConfigFromEnv({ MIDNIGHT_AUCTIONEER_PK: pk })!), "function");
});
