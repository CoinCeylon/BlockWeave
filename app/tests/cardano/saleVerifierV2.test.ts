// The v2 Midnight sale check: a v2 sale is converted to the v1 shape and checked by the SAME verifier (Person B's),
// here with a fake ledger reader. Covers the mapping, every refusal, network failure, and the environment switch.
import test from "node:test";
import assert from "node:assert/strict";
import { createMidnightSaleVerifier, type AuctionPublicView } from "../../src/lib/midnight/saleVerifier";
import { adaptSaleVerifier, midnightSaleOf } from "../../src/lib/cardano/v2/saleVerifierV2";
import { v2SaleVerifier } from "../../src/lib/cardano/v2/serverV2";
import type { SaleV2 } from "../../src/lib/cardano/v2/types";
import { demoSale, demoBrokerage, demoOrigin, demoProcessing } from "../../src/lib/cardano/v2/demoData";

const AUCTIONEER = "ab".repeat(32);
const AUCTION = "cd".repeat(32);
const WINNER = "ef".repeat(32);
const LOT = "12".repeat(32);

const base = (): SaleV2 => {
  const o = demoOrigin("L", "2026-11-24");
  const s = demoSale("L", demoBrokerage("L", demoProcessing("L", o)));
  return { ...s, source: "midnight", midnightAuctionId: AUCTION, midnightResultRef: "R-1", winnerId: WINNER, winningPriceMinorPerKg: 125_000n };
};
const view = (over: Partial<AuctionPublicView> = {}): AuctionPublicView => ({ phase: "CLOSED", lotId: LOT, auctioneer: AUCTIONEER, winner: WINNER, winningPrice: 1250n, ...over });
const verifier = (v: AuctionPublicView | null | Error) =>
  adaptSaleVerifier(createMidnightSaleVerifier({ indexer: "x", indexerWS: "y", auctioneerPk: AUCTIONEER }, async () => { if (v instanceof Error) throw v; return v; }));

test("the mapping: winner, whole rupees per kg, and the auction contract address", () => {
  assert.deepEqual(midnightSaleOf(base()), { ok: true, sale: { winner: WINNER, priceLkr: 1250, auctionId: AUCTION } });
});

test("a sale that cannot be checked against Midnight is refused in words", () => {
  const no = (s: Partial<SaleV2>, re: RegExp) => { const r = midnightSaleOf({ ...base(), ...s }); assert.equal(r.ok, false); assert.match((r as { reason: string }).reason, re); };
  no({ source: "demo-manual" }, /source midnight/);
  no({ midnightAuctionId: null }, /needs the Midnight auction id/);
  no({ midnightAuctionId: "" }, /needs the Midnight auction id/);
  no({ winningPriceMinorPerKg: 0n }, /must be positive/);
  no({ winningPriceMinorPerKg: -100n }, /must be positive/);
  no({ winningPriceMinorPerKg: 125_050n }, /whole number of rupees/);
  no({ winningPriceMinorPerKg: 100n * BigInt(Number.MAX_SAFE_INTEGER) * 2n }, /too large/);
});

test("a matching closed auction is accepted", async () => {
  assert.deepEqual(await verifier(view())(base(), LOT), { ok: true });
});

test("each way the sale can disagree with the Midnight ledger is refused with Midnight's own reason", async () => {
  const cases: [string, AuctionPublicView | null, Partial<SaleV2>, RegExp][] = [
    ["auction not found", null, {}, /not found on Midnight/],
    ["run by someone else", view({ auctioneer: "99".repeat(32) }), {}, /not run by TeaTrail/],
    ["still open", view({ phase: "REVEAL" }), {}, /still open/],
    ["closed with no sale", view({ winningPrice: 0n }), {}, /no sale/],
    ["a different lot", view({ lotId: "34".repeat(32) }), {}, /different lot/],
    ["a different winner", view({ winner: "56".repeat(32) }), {}, /Winner does not match/],
    ["a different price", view({ winningPrice: 1300n }), {}, /Price does not match/],
    ["not a contract address", view(), { midnightAuctionId: "MN-AUCTION-1" }, /not a Midnight contract address/],
  ];
  for (const [what, v, over, re] of cases) {
    const r = await verifier(v)({ ...base(), ...over }, LOT);
    assert.equal(r.ok, false, what);
    assert.match((r as { reason: string }).reason, re, what);
  }
});

test("an unreachable Midnight indexer throws (the route reports it as unreachable); it never counts as a pass", async () => {
  await assert.rejects(verifier(new Error("indexer down"))(base(), LOT), /indexer down/);
});

test("the mapping is applied BEFORE Midnight is asked: a bad sale never reaches the reader", async () => {
  let asked = 0;
  const v = adaptSaleVerifier(createMidnightSaleVerifier({ indexer: "x", indexerWS: "y", auctioneerPk: AUCTIONEER }, async () => { asked++; return view(); }));
  assert.equal((await v({ ...base(), winningPriceMinorPerKg: 125_050n }, LOT)).ok, false);
  assert.equal((await v({ ...base(), source: "demo-manual" }, LOT)).ok, false);
  assert.equal(asked, 0);
});

test("the server switch: off without MIDNIGHT_AUCTIONEER_PK, off (logged) with a malformed key, on with a valid one", () => {
  assert.equal(v2SaleVerifier({}), undefined);
  const log = console.error;
  const lines: string[] = [];
  console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try { assert.equal(v2SaleVerifier({ MIDNIGHT_AUCTIONEER_PK: "not-hex" }), undefined); } finally { console.error = log; }
  assert.ok(lines.some((l) => /Midnight sale verification is OFF/.test(l)));
  assert.equal(typeof v2SaleVerifier({ MIDNIGHT_AUCTIONEER_PK: AUCTIONEER }), "function");
});
