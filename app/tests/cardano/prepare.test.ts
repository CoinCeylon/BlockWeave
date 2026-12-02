import test from "node:test";
import assert from "node:assert/strict";
import { MeshWallet, deserializeAddress, type UTxO } from "@meshsdk/core";
import { assessPrep, CHECKPOINT_PREP, ESTATE_PREP, validatePrepPolicy } from "../../src/lib/cardano/utxoPrep";
import { runPrepare, type PrepareDeps } from "../../scripts/cardano/prepareRunner";
import { buildAndSignFundingTx } from "../../scripts/cardano/fundingTx";
import { ROLES, type RoleName } from "../../src/lib/cardano/script";

const A = "addr_test1qexample";
const u = (ada: number, i = 0, hash = "ab", extra: { unit: string; quantity: string }[] = []): UTxO => ({
  input: { txHash: hash.repeat(32).slice(0, 64), outputIndex: i },
  output: { address: A, amount: [{ unit: "lovelace", quantity: String(Math.round(ada * 1e6)) }, ...extra] },
});
const TOK = [{ unit: "ab".repeat(28) + "01", quantity: "1" }];

// ---- pure assessment -----------------------------------------------------------------------

test("single big UTxO: split a collateral UTxO off it", () => {
  const a = assessPrep([u(9939.82)], ESTATE_PREP);
  assert.equal(a.status, "split");
  if (a.status === "split") assert.equal(a.collateralLovelace, 5_000_000n);
});

test("already shaped: collateral-sized UTxO plus a big one is ready", () => {
  const a = assessPrep([u(9934, 0, "aa"), u(5, 1, "bb")], ESTATE_PREP);
  assert.equal(a.status, "ready");
  if (a.status === "ready") {
    assert.equal(a.collateral.input.txHash.slice(0, 2), "bb");
    assert.equal(a.spend.input.txHash.slice(0, 2), "aa");
  }
});

test("picks the smallest valid collateral and the largest spend UTxO", () => {
  const a = assessPrep([u(8, 0, "c1"), u(6, 1, "c2"), u(40, 2, "c3"), u(500, 3, "c4")], ESTATE_PREP);
  assert.equal(a.status, "ready");
  if (a.status === "ready") {
    assert.equal(a.collateral.input.txHash.slice(0, 2), "c2");
    assert.equal(a.spend.input.txHash.slice(0, 2), "c4");
  }
});

test("a token-carrying UTxO is never collateral or seed", () => {
  assert.equal(assessPrep([u(5, 0, "aa", TOK), u(500, 1, "bb", TOK)], ESTATE_PREP).status, "blocked");
  assert.equal(assessPrep([u(9000, 0, "aa", TOK), u(30, 1, "bb")], ESTATE_PREP).status, "split");
});

test("collateral exists but nothing else can be spent: blocked", () => {
  const a = assessPrep([u(5)], ESTATE_PREP);
  assert.equal(a.status, "blocked");
});

test("too little to split: blocked, with a message that says how much is needed", () => {
  const a = assessPrep([u(12)], ESTATE_PREP); // needs 5 + 10 + 1
  assert.equal(a.status, "blocked");
  if (a.status === "blocked") assert.match(a.reason, /needs at least/);
  assert.equal(assessPrep([], ESTATE_PREP).status, "blocked");
});

test("a 15 tADA checkpoint wallet splits, but the same wallet is too small for the estate policy", () => {
  assert.equal(assessPrep([u(15)], CHECKPOINT_PREP).status, "split");
  assert.equal(assessPrep([u(15)], ESTATE_PREP).status, "blocked");
});

test("an over-sized collateral candidate (> 10 tADA) is not accepted as collateral", () => {
  assert.equal(assessPrep([u(11, 0, "aa"), u(300, 1, "bb")], ESTATE_PREP).status, "split");
});

test("policy validation", () => {
  assert.doesNotThrow(() => validatePrepPolicy(ESTATE_PREP));
  assert.throws(() => validatePrepPolicy({ ...ESTATE_PREP, collateralLovelace: 1n }));
  assert.throws(() => validatePrepPolicy({ ...ESTATE_PREP, collateralLovelace: 50_000_000n }));
  assert.throws(() => validatePrepPolicy({ ...ESTATE_PREP, feeBufferLovelace: 0n }));
});

// ---- the real split transaction, built offline -------------------------------------------------

test("the split tx is a self-transfer: collateral output + change, both back to the same wallet", async () => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  const src: UTxO = { input: { txHash: "ab".repeat(32), outputIndex: 0 }, output: { address: addr, amount: [{ unit: "lovelace", quantity: "9939821431" }] } };
  const r = await buildAndSignFundingTx({ wallet: w, fromAddress: addr, utxos: [src], outputs: [{ address: addr, lovelace: 5_000_000n }] });
  assert.equal(r.changeLovelace + r.fee + 5_000_000n, 9_939_821_431n);
  assert.ok(r.fee < 1_000_000n);
  assert.ok(deserializeAddress(addr).pubKeyHash);
});

// ---- runner against a fake chain ---------------------------------------------------------------

type Chain = { utxos: Record<RoleName, UTxO[]>; confirmed: Set<string>; submitted: string[]; pend: Partial<Record<RoleName, string>>; logs: string[] };

function fake(over: Partial<Record<RoleName, UTxO[]>> = {}, opts: { answer?: boolean; failSubmit?: boolean; neverConfirm?: boolean; fee?: bigint } = {}) {
  const c: Chain = {
    utxos: Object.fromEntries(ROLES.map((r) => [r, over[r] ?? [u(15, 0, r.slice(0, 2).padEnd(2, "0"))]])) as Chain["utxos"],
    confirmed: new Set(), submitted: [], pend: {}, logs: [],
  };
  const pendingTx = new Map<string, () => void>();
  const deps: PrepareDeps = {
    utxos: async (r) => c.utxos[r],
    txStatus: async (h) => ({ confirmed: c.confirmed.has(h) }),
    prepareSplit: async (role, source, col) => {
      const hash = Buffer.from(role).toString("hex").padEnd(64, "e");
      const total = BigInt(source.output.amount[0].quantity);
      const fee = opts.fee ?? 170_000n;
      pendingTx.set(hash, () => {
        c.utxos[role] = [
          { input: { txHash: hash, outputIndex: 0 }, output: { address: A, amount: [{ unit: "lovelace", quantity: col.toString() }] } },
          { input: { txHash: hash, outputIndex: 1 }, output: { address: A, amount: [{ unit: "lovelace", quantity: (total - col - fee).toString() }] } },
        ];
      });
      return { signedTx: hash, txHash: hash, fee };
    },
    submit: async (tx) => {
      if (opts.failSubmit) throw new Error("node said no");
      c.submitted.push(tx);
      if (!opts.neverConfirm) { pendingTx.get(tx)!(); c.confirmed.add(tx); }
      return tx;
    },
    confirm: async () => opts.answer ?? true,
    pending: { read: () => ({ ...c.pend }), write: (m) => { c.pend = { ...m }; } },
    log: (l) => c.logs.push(l),
    sleep: async () => {},
  };
  return { c, deps };
}
const O = (roles: RoleName[], dryRun = false) => ({ roles, policyFor: (r: RoleName) => (r === "estate" ? ESTATE_PREP : CHECKPOINT_PREP), dryRun, timeoutMs: 1000, pollMs: 10 });

test("runner: dry run shows the plan and signs nothing", async () => {
  const { c, deps } = fake({ estate: [u(9939)] });
  assert.equal(await runPrepare(deps, O(["estate"], true)), 0);
  assert.equal(c.submitted.length, 0);
  assert.ok(c.logs.join("\n").includes("SPLIT"));
});

test("runner: splits, waits, verifies, clears the journal, exits 0", async () => {
  const { c, deps } = fake({ estate: [u(9939)] });
  assert.equal(await runPrepare(deps, O(["estate"])), 0);
  assert.equal(c.submitted.length, 1);
  assert.deepEqual(c.pend, {});
  assert.equal(assessPrep(c.utxos.estate, ESTATE_PREP).status, "ready");
});

test("runner: second run is a no-op once the wallet is ready", async () => {
  const { c, deps } = fake({ estate: [u(9939)] });
  await runPrepare(deps, O(["estate"]));
  const before = c.submitted.length;
  assert.equal(await runPrepare(deps, O(["estate"])), 0);
  assert.equal(c.submitted.length, before);
});

test("runner: all five roles, each with its own policy", async () => {
  const { c, deps } = fake({ estate: [u(9939)] });
  assert.equal(await runPrepare(deps, O([...ROLES])), 0);
  assert.equal(c.submitted.length, 5);
  for (const r of ROLES) assert.equal(assessPrep(c.utxos[r], r === "estate" ? ESTATE_PREP : CHECKPOINT_PREP).status, "ready");
});

test("runner: declined confirmation submits nothing", async () => {
  const { c, deps } = fake({ estate: [u(9939)] }, { answer: false });
  assert.equal(await runPrepare(deps, O(["estate"])), 1);
  assert.equal(c.submitted.length, 0);
});

test("runner: blocked wallet is reported, nothing is submitted", async () => {
  const { c, deps } = fake({ estate: [u(12)] });
  assert.equal(await runPrepare(deps, O(["estate"])), 1);
  assert.equal(c.submitted.length, 0);
  assert.ok(c.logs.join("\n").includes("BLOCKED"));
});

test("runner: a fee above the safety buffer aborts before anything is submitted", async () => {
  const { c, deps } = fake({ estate: [u(9939)] }, { fee: 2_000_000n });
  assert.equal(await runPrepare(deps, O(["estate"])), 1);
  assert.equal(c.submitted.length, 0);
});

test("runner: submit failure submits nothing and exits 1", async () => {
  const { c, deps } = fake({ estate: [u(9939)] }, { failSubmit: true });
  assert.equal(await runPrepare(deps, O(["estate"])), 1);
  assert.deepEqual(c.pend, {});
});

test("runner: timeout exits 2, keeps the journal, and the next run refuses to resend", async () => {
  const { c, deps } = fake({ estate: [u(9939)] }, { neverConfirm: true });
  assert.equal(await runPrepare(deps, O(["estate"])), 2);
  assert.ok(c.pend.estate);
  const n = c.submitted.length;
  assert.equal(await runPrepare(deps, O(["estate"])), 1);
  assert.equal(c.submitted.length, n, "must not submit a second split while the first is pending");
  assert.ok(c.logs.join("\n").includes("not confirmed yet"));
});

test("runner: a confirmed earlier split clears the journal and is not repeated", async () => {
  const { c, deps } = fake({ estate: [u(9939)] }, { neverConfirm: true });
  await runPrepare(deps, O(["estate"]));
  const h = c.pend.estate!;
  c.confirmed.add(h);
  c.utxos.estate = [u(5, 0, "dd"), u(9934, 1, "ee")]; // what the split produced
  assert.equal(await runPrepare(deps, O(["estate"])), 0);
  assert.deepEqual(c.pend, {});
  assert.equal(c.submitted.length, 1);
});
