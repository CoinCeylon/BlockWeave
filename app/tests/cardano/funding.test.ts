import test from "node:test";
import assert from "node:assert/strict";
import { ADA, DEFAULT_POLICY, fmtAda, parseAdaToLovelace, planFunding, validatePolicy, type WalletBalance } from "../../src/lib/cardano/funding";
import { ROLES, type RoleName } from "../../src/lib/cardano/script";

const wb = (role: RoleName, ada: number, pure = ada): WalletBalance => ({
  role, address: `addr_test_${role}`, lovelace: BigInt(Math.round(ada * 1e6)), utxoCount: ada > 0 ? 1 : 0,
  largestPureAdaUtxo: BigInt(Math.round(pure * 1e6)),
});
const all = (m: Partial<Record<RoleName, number>>) => ROLES.map((r) => wb(r, m[r] ?? 0));

test("nobody funded: nothing to plan, everyone reported unfundable", () => {
  const p = planFunding(all({}));
  assert.equal(p.transfers.length, 0);
  assert.deepEqual(p.unfundable, [...ROLES]);
});

test("one rich wallet funds the other four in a single batched tx", () => {
  const p = planFunding(all({ estate: 200 }));
  assert.equal(p.transfers.length, 1);
  const t = p.transfers[0];
  assert.equal(t.from, "estate");
  assert.deepEqual(t.outputs.map((o) => o.to), ["factory", "broker", "auctioneer", "exporter"]);
  assert.ok(t.outputs.every((o) => o.lovelace === 15n * ADA));
  assert.equal(p.unfundable.length, 0);
});

test("donor always keeps its reserve plus fee buffer", () => {
  // 20 reserve + 0.5 fee + 15 = 35.5 is the minimum to fund one wallet
  assert.equal(planFunding(all({ estate: 35.4 })).transfers.length, 0);
  const ok = planFunding(all({ estate: 35.5 }));
  assert.equal(ok.transfers[0].outputs.length, 1);
  assert.deepEqual(ok.unfundable, ["factory", "broker", "auctioneer", "exporter"].slice(1));
});

test("a donor with room for two funds exactly two", () => {
  const p = planFunding(all({ broker: 50.5 }));
  assert.equal(p.transfers[0].outputs.length, 2);
  assert.equal(p.unfundable.length, 2);
});

test("already funded wallets are never touched", () => {
  const p = planFunding(all({ estate: 200, factory: 12, broker: 10 }));
  const targets = p.transfers.flatMap((t) => t.outputs.map((o) => o.to));
  assert.deepEqual(targets, ["auctioneer", "exporter"]);
});

test("enough ADA but no collateral-sized pure-ADA UTxO still counts as unfunded", () => {
  const bals = ROLES.map((r) => (r === "factory" ? wb(r, 12, 2) : r === "estate" ? wb(r, 200) : wb(r, 12)));
  const p = planFunding(bals);
  assert.deepEqual(p.transfers.flatMap((t) => t.outputs.map((o) => o.to)), ["factory"]);
  assert.match(p.assessments.find((a) => a.role === "factory")!.reason!, /collateral/);
});

test("richest donor is used first; recipients are never donors", () => {
  const p = planFunding(all({ estate: 60, auctioneer: 300 }));
  assert.equal(p.transfers[0].from, "auctioneer");
  for (const t of p.transfers) for (const o of t.outputs) assert.notEqual(o.to, t.from);
});

test("invariant over many random balance sets: reserve kept, amounts exact, no self-funding", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 500; i++) {
    const bals = ROLES.map((r) => wb(r, Math.round(rnd() * 120 * 1e6) / 1e6));
    const p = planFunding(bals);
    const spent = new Map<RoleName, bigint>();
    for (const t of p.transfers) {
      for (const o of t.outputs) {
        assert.equal(o.lovelace, DEFAULT_POLICY.transferLovelace);
        assert.notEqual(o.to, t.from);
        spent.set(t.from, (spent.get(t.from) ?? 0n) + o.lovelace);
      }
    }
    for (const [role, amount] of spent) {
      const bal = bals.find((b) => b.role === role)!.lovelace;
      assert.ok(bal - amount - DEFAULT_POLICY.feeBufferLovelace >= DEFAULT_POLICY.donorReserveLovelace, `${role} would drop below reserve`);
    }
    const funded = new Set(p.transfers.flatMap((t) => t.outputs.map((o) => o.to)));
    for (const r of p.unfundable) assert.ok(!funded.has(r));
  }
});

test("policy validation", () => {
  assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, transferLovelace: 2n * ADA }));
  assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, transferLovelace: 600n * ADA }));
  assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, donorReserveLovelace: 5n * ADA }));
  assert.doesNotThrow(() => validatePolicy(DEFAULT_POLICY));
});

test("ADA formatting is exact and parsing rejects junk", () => {
  assert.equal(fmtAda(1_234_567_890n), "1,234.567890");
  assert.equal(fmtAda(0n), "0.000000");
  assert.equal(fmtAda(15n * ADA), "15.000000");
  assert.equal(parseAdaToLovelace("15"), 15n * ADA);
  assert.equal(parseAdaToLovelace("0.5"), 500_000n);
  assert.throws(() => parseAdaToLovelace("1e3"));
  assert.throws(() => parseAdaToLovelace("-1"));
  assert.throws(() => parseAdaToLovelace("1.1234567"));
});
