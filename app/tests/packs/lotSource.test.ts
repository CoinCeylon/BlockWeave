import assert from "node:assert/strict";
import test from "node:test";
import { LotSourceError, createLotSource, type ChainLotReader } from "../../src/lib/packs/lotSource";
import type { PackRecord } from "../../src/lib/packs/store";
import { createRateLimiter } from "../../src/lib/packs/rateLimit";

const POLICY = "a".repeat(56);
const pack = (o: Partial<PackRecord> = {}): PackRecord => ({ packHash: "0".repeat(64), lotName: "ab".repeat(32), source: "chain", batch: "t", createdAt: 1, policyId: POLICY, ...o });
const reader = (lot: Awaited<ReturnType<ChainLotReader["lot"]>>, policyId = POLICY): (() => Promise<ChainLotReader>) => async () => ({ policyId, lot: async () => lot });

test("chain pack: only an Exported lot with a sound history is exported", async () => {
  const ok = createLotSource({ liveChain: true, chain: reader({ stage: "Exported", chain: { historyOk: true } }) });
  assert.deepEqual(await ok.check(pack()), { exported: true });
  for (const stage of ["Harvested", "Processed", "Brokered", "Sold"]) {
    const s = createLotSource({ liveChain: true, chain: reader({ stage, chain: { historyOk: true } }) });
    assert.equal((await s.check(pack())).exported, false, stage);
  }
  const broken = createLotSource({ liveChain: true, chain: reader({ stage: "Exported", chain: { historyOk: false } }) });
  assert.equal((await broken.check(pack())).exported, false, "a history that does not check out never counts");
  const missing = createLotSource({ liveChain: true, chain: reader(null) });
  assert.equal((await missing.check(pack())).exported, false);
});

test("chain pack from a different deployment is refused", async () => {
  const s = createLotSource({ liveChain: true, chain: reader({ stage: "Exported", chain: { historyOk: true } }, "b".repeat(56)) });
  assert.equal((await s.check(pack())).exported, false);
});

test("chain pack on a server that is not on the chain throws (fails closed, never guesses)", async () => {
  const s = createLotSource({ liveChain: false, chain: reader({ stage: "Exported", chain: { historyOk: true } }) });
  await assert.rejects(s.check(pack()), LotSourceError);
});

test("an unreachable chain throws instead of answering", async () => {
  const s = createLotSource({ liveChain: true, chain: async () => ({ policyId: POLICY, lot: async () => { throw new Error("blockfrost down"); } }) });
  await assert.rejects(s.check(pack()));
});

test("specimen packs follow their labelled demo stage, and are refused by a live-chain server", async () => {
  const mock = createLotSource({ liveChain: false, chain: reader(null) });
  assert.deepEqual(await mock.check(pack({ source: "mock", mockStage: "Exported" })), { exported: true });
  assert.equal((await mock.check(pack({ source: "mock", mockStage: "Sold" }))).exported, false);
  assert.equal((await mock.check(pack({ source: "mock" }))).exported, false);
  const live = createLotSource({ liveChain: true, chain: reader({ stage: "Exported", chain: { historyOk: true } }) });
  assert.equal((await live.check(pack({ source: "mock", mockStage: "Exported" }))).exported, false);
});

test("rate limiter: window slides, keys are independent, memory is bounded", () => {
  let now = 0;
  const l = createRateLimiter({ limit: 2, windowMs: 1000, now: () => now, maxKeys: 3 });
  assert.ok(l.allow("a") && l.allow("a"));
  assert.equal(l.allow("a"), false);
  assert.equal(l.retryAfter("a"), 1);
  assert.ok(l.allow("b"));
  now = 1001;
  assert.ok(l.allow("a"), "the window has passed");
  for (const k of ["c", "d", "e", "f"]) assert.ok(l.allow(k));
  assert.ok(l.allow("a"), "an evicted key starts fresh rather than crashing");
});
