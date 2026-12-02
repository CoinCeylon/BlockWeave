import test from "node:test";
import assert from "node:assert/strict";
import { ADA, DEFAULT_POLICY, type PlannedTransfer, type WalletBalance } from "../../src/lib/cardano/funding";
import { ROLES, type RoleName } from "../../src/lib/cardano/script";
import { runFunding, type FundingDeps, type RunOptions } from "../../scripts/cardano/fundRunner";

const OPTS: RunOptions = { policy: DEFAULT_POLICY, dryRun: false, ignorePending: false, timeoutMs: 60_000, pollMs: 10_000 };
const FEE = 170_000n;

/** A tiny in-memory chain: txs confirm (and move money) after `confirmAfter` status polls. */
function fake(init: Partial<Record<RoleName, number>>, o: { answer?: boolean; neverConfirm?: boolean; confirmAfter?: number; failPrepareFor?: RoleName; fee?: bigint; pending?: string[]; knownConfirmed?: string[] } = {}) {
  const bal = new Map<RoleName, bigint>(ROLES.map((r) => [r, BigInt(Math.round((init[r] ?? 0) * 1e6))]));
  const txs = new Map<string, { t: PlannedTransfer; polls: number; applied: boolean }>();
  const byTx = new Map<string, PlannedTransfer>();
  const calls = { prepare: 0, submit: 0, confirm: 0 };
  let pending = [...(o.pending ?? [])];
  const logs: string[] = [];
  const fee = o.fee ?? FEE;
  const deps: FundingDeps = {
    async fetchBalances() {
      return ROLES.map((r): WalletBalance => ({ role: r, address: `addr_test_${r}`, lovelace: bal.get(r)!, utxoCount: bal.get(r)! > 0n ? 1 : 0, largestPureAdaUtxo: bal.get(r)! }));
    },
    async txStatus(h) {
      if ((o.knownConfirmed ?? []).includes(h)) return { confirmed: true };
      const x = txs.get(h);
      if (!x || o.neverConfirm) return { confirmed: false };
      if (++x.polls > (o.confirmAfter ?? 1) && !x.applied) {
        x.applied = true;
        bal.set(x.t.from, bal.get(x.t.from)! - x.t.outputs.reduce((s, q) => s + q.lovelace, 0n) - fee);
        for (const q of x.t.outputs) bal.set(q.to, bal.get(q.to)! + q.lovelace);
      }
      return x.applied ? { confirmed: true, block: "blk", fee } : { confirmed: false };
    },
    async prepare(t) {
      calls.prepare++;
      if (t.from === o.failPrepareFor) throw new Error("address mismatch");
      byTx.set(`signed:${t.from}`, t);
      return { signedTx: `signed:${t.from}`, txHash: `hash_${t.from}`, fee };
    },
    async submit(s) { calls.submit++; const t = byTx.get(s)!; txs.set(`hash_${t.from}`, { t, polls: 0, applied: false }); return `hash_${t.from}`; },
    async confirm() { calls.confirm++; return o.answer ?? true; },
    pending: { read: () => pending, write: (h) => { pending = h; } },
    log: (l) => logs.push(l),
    sleep: async () => {},
  };
  return { deps, bal, calls, logs, pending: () => pending };
}

test("happy path: confirm, submit, wait, verify, clear pending", async () => {
  const f = fake({ estate: 200 });
  assert.equal(await runFunding(f.deps, OPTS), 0);
  for (const r of ["factory", "broker", "auctioneer", "exporter"] as RoleName[]) assert.equal(f.bal.get(r), 15n * ADA);
  assert.equal(f.bal.get("estate"), 200n * ADA - 60n * ADA - FEE);
  assert.deepEqual(f.pending(), []);
  assert.equal(f.calls.submit, 1, "one batched tx");
  assert.match(f.logs.join("\n"), /All transfers confirmed and verified/);
});

test("dry run signs and submits nothing and never asks for confirmation", async () => {
  const f = fake({ estate: 200 });
  assert.equal(await runFunding(f.deps, { ...OPTS, dryRun: true }), 0);
  assert.deepEqual(f.calls, { prepare: 0, submit: 0, confirm: 0 });
  assert.match(f.logs.join("\n"), /PROPOSED TRANSFERS/);
});

test("declining the prompt submits nothing", async () => {
  const f = fake({ estate: 200 }, { answer: false });
  assert.equal(await runFunding(f.deps, OPTS), 1);
  assert.equal(f.calls.prepare, 0);
  assert.equal(f.calls.submit, 0);
});

test("preflight failure on any donor aborts BEFORE anything is submitted", async () => {
  const f = fake({ auctioneer: 55.5, estate: 40 }, { failPrepareFor: "estate" });
  assert.equal(await runFunding(f.deps, OPTS), 1);
  assert.equal(f.calls.prepare, 2, "both were prepared");
  assert.equal(f.calls.submit, 0, "none were submitted");
  assert.deepEqual(f.pending(), []);
});

test("a fee above the safety buffer aborts before submitting", async () => {
  const f = fake({ estate: 200 }, { fee: 900_000n });
  assert.equal(await runFunding(f.deps, OPTS), 1);
  assert.equal(f.calls.submit, 0);
});

test("two donors produce two transactions", async () => {
  const f = fake({ auctioneer: 55.5, estate: 40 });
  assert.equal(await runFunding(f.deps, OPTS), 0);
  assert.equal(f.calls.submit, 2);
  for (const r of ["factory", "broker", "exporter"] as RoleName[]) assert.equal(f.bal.get(r), 15n * ADA);
});

test("confirmation timeout: exit 2, hash stays in pending, nothing re-sent", async () => {
  const f = fake({ estate: 200 }, { neverConfirm: true });
  assert.equal(await runFunding(f.deps, OPTS), 2);
  assert.deepEqual(f.pending(), ["hash_estate"]);
  assert.equal(f.calls.submit, 1);
  assert.match(f.logs.join("\n"), /Do NOT resend/);
});

test("an earlier unconfirmed transfer blocks planning; --ignore-pending overrides", async () => {
  const blocked = fake({ estate: 200 }, { pending: ["hash_old"] });
  assert.equal(await runFunding(blocked.deps, OPTS), 1);
  assert.equal(blocked.calls.confirm + blocked.calls.submit, 0);
  assert.deepEqual(blocked.pending(), ["hash_old"]);

  const forced = fake({ estate: 200 }, { pending: ["hash_old"] });
  assert.equal(await runFunding(forced.deps, { ...OPTS, ignorePending: true }), 0);
});

test("confirmed earlier transfers are cleared and planning proceeds", async () => {
  const f = fake({ estate: 200 }, { pending: ["hash_old"], knownConfirmed: ["hash_old"] });
  assert.equal(await runFunding(f.deps, OPTS), 0);
  assert.deepEqual(f.pending(), []);
});

test("no donor with spare funds: exits 1 and submits nothing", async () => {
  const f = fake({ estate: 12, factory: 3 });
  assert.equal(await runFunding(f.deps, OPTS), 1);
  assert.deepEqual(f.calls, { prepare: 0, submit: 0, confirm: 0 });
  assert.match(f.logs.join("\n"), /Nothing can be funded/);
});

test("everything already funded: exits 0 with nothing to do", async () => {
  const f = fake({ estate: 30, factory: 30, broker: 30, auctioneer: 30, exporter: 30 });
  assert.equal(await runFunding(f.deps, OPTS), 0);
  assert.match(f.logs.join("\n"), /already have enough/);
});
