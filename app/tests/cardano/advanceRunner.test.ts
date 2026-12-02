// End to end, offline: the REAL builder, the REAL compiled validator (evaluated by Scalus), REAL signing
// with throwaway wallets, the REAL runner, journal logic and verifiers. Only the network is faked, and
// the fake ledger is driven by the bytes of the transactions that were actually submitted.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  MeshTxBuilder, MeshWallet, deserializeAddress, resolveTxHash, type IEvaluator, type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, ROLES, type Blueprint, type DerivedScript, type Registry, type RoleName } from "../../src/lib/cardano/script";
import { buildMintTx } from "../../src/lib/cardano/mintTx";
import { buildAdvanceTx, CHECKPOINT_ROLES, type CheckpointRole } from "../../src/lib/cardano/advanceTx";
import { advanceRedeemer, dataToCbor, lotDatumCbor, type LotDatumFields } from "../../src/lib/cardano/codecs";
import { runAdvance, type AdvanceDeps, type AdvanceEntry, type AdvanceJournal, type AdvanceOptions } from "../../scripts/cardano/advanceRunner";
import { verifyAdvance, verifyJourney, type AdvanceVerifyContext } from "../../scripts/cardano/advanceVerify";
import { readLotState } from "../../scripts/cardano/lotState";
import { FakeChain } from "./fakeChain";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const ada = (n: number) => String(n * 1_000_000);

type W = { w: MeshWallet; addr: string; pkh: string };
const mk = async (): Promise<W> => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  return { w, addr, pkh: deserializeAddress(addr).pubKeyHash };
};

type World = {
  chain: FakeChain; script: DerivedScript; wallets: Record<RoleName, W>; ctx: AdvanceVerifyContext;
  lotName: string; journal: AdvanceJournal; logs: string[]; signs: number; deps: AdvanceDeps;
};
let world: World;

const scalusFor = (chain: FakeChain): IEvaluator => {
  const s = new OfflineEvaluatorScalus({ fetchUTxOs: async () => { throw new Error("offline test tried to fetch from chain"); } } as any, "preprod", undefined, COST_MODELS);
  return { evaluateTx: (tx, extra, chained) => s.evaluateTx(tx, [...(extra ?? []), ...chain.unspentUtxos()], chained) };
};

async function newWorld(): Promise<World> {
  const wallets = Object.fromEntries(await Promise.all(ROLES.map(async (r) => [r, await mk()]))) as Record<RoleName, W>;
  const reg: Registry = Object.fromEntries(ROLES.map((r) => [r, [wallets[r].pkh]])) as Registry;
  const script = deriveScript(lotTrackerCode(bp), reg);
  const chain = new FakeChain();
  const evaluator = scalusFor(chain);

  // fund every wallet like cardano:fund + cardano:prepare would: a 5 tADA collateral UTxO and a spendable one
  ROLES.forEach((r, i) => {
    chain.addUtxo(wallets[r].addr, ada(5), `b${i}`.repeat(32).slice(0, 64), 0);
    chain.addUtxo(wallets[r].addr, ada(r === "estate" ? 500 : 50), `c${i}`.repeat(32).slice(0, 64), 0);
  });

  // mint a real lot with the real D3 builder, sign it, apply it to the ledger
  const estate = wallets.estate;
  const utxos = await chain.reader.addressUtxos(estate.addr);
  const collateral = utxos.find((u) => u.output.amount[0].quantity === ada(5))!;
  const seed = utxos.find((u) => u.output.amount[0].quantity === ada(500))!;
  const m = await buildMintTx({
    appliedCode: script.appliedCode, policyId: script.policyId, scriptAddress: script.scriptAddress, estateAddress: estate.addr, estatePkh: estate.pkh,
    seed, collateral, spendable: [], lot: { region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20), note: "" },
    evaluator, costModels: COST_MODELS, nowMs: Date.UTC(2026, 10, 26),
  });
  const signed = await estate.w.signTx(m.unsignedTx, true);
  chain.apply(resolveTxHash(signed), signed);

  const roleKeys = Object.fromEntries(ROLES.map((r) => [r, wallets[r].pkh])) as Record<RoleName, string>;
  const ctx: AdvanceVerifyContext = { policyId: script.policyId, scriptAddress: script.scriptAddress, roleKeys };
  const w: World = { chain, script, wallets, ctx, lotName: m.lotName, journal: { entries: [] }, logs: [], signs: 0, deps: undefined as any };
  w.deps = {
    scriptAddress: script.scriptAddress,
    policyId: script.policyId,
    utxos: (role) => chain.reader.addressUtxos(wallets[role].addr),
    lotState: (name) => readLotState(chain.reader, ctx, name),
    tip: () => chain.reader.tip(),
    txDetail: (h) => chain.reader.txDetail(h),
    build: ({ role, lot, collateral: c, spendable, advance }) =>
      buildAdvanceTx({
        appliedCode: script.appliedCode, policyId: script.policyId, scriptAddress: script.scriptAddress,
        role, roleAddress: wallets[role].addr, rolePkh: wallets[role].pkh, lot, collateral: c, spendable, advance,
        evaluator, costModels: COST_MODELS, nowMs: Date.UTC(2026, 10, 26),
      }),
    async sign(role, unsignedTx, expected) {
      w.signs++;
      const signedTx = await wallets[role].w.signTx(unsignedTx, true);
      if (resolveTxHash(signedTx) !== expected) throw new Error("signing changed the transaction id");
      return signedTx;
    },
    submit: (tx) => chain.submit(tx),
    verify: (e) => verifyAdvance(chain.reader, ctx, e),
    journal: { read: () => JSON.parse(JSON.stringify(w.journal)), write: (j) => { w.journal = JSON.parse(JSON.stringify(j)); } },
    confirm: async () => true,
    log: (l) => w.logs.push(l),
    sleep: async () => { chain.slot += 0; },
    now: () => "2026-11-26T00:00:00.000Z",
  };
  return w;
}

beforeEach(async () => { world = await newWorld(); });

const STEPS: Array<[CheckpointRole, AdvanceOptions["advance"]]> = [
  ["factory", { note: "CTC, 1180 kg" }],
  ["broker", { note: "Lot 42" }],
  ["auctioneer", { note: "", sale: { winner: "buyer-7", priceLkr: 1450, auctionId: "auction-1" } }],
  ["exporter", { note: "HAM, container 7" }],
];
const opts = (role: CheckpointRole | undefined, advance: AdvanceOptions["advance"], over: Partial<AdvanceOptions> = {}): AdvanceOptions => ({
  lotName: world.lotName, role, advance, dryRun: false, recover: false, resubmit: false, timeoutMs: 1000, pollMs: 500, ...over,
});
const logged = (re: RegExp) => world.logs.some((l) => re.test(l));
const entry = (i: number): AdvanceEntry => world.journal.entries[i];

// ---- the whole journey ---------------------------------------------------------------------------

test("factory, broker, auctioneer and exporter each record a checkpoint through the runner; the verifiers accept the real chain state", async () => {
  for (const [role, adv] of STEPS) {
    assert.equal(await runAdvance(world.deps, opts(role, adv)), 0, `${role}: ${world.logs.slice(-6).join(" | ")}`);
  }
  assert.equal(world.journal.entries.length, 4);
  assert.deepEqual(world.journal.entries.map((e) => e.status), ["confirmed", "confirmed", "confirmed", "confirmed"]);
  assert.deepEqual(world.journal.entries.map((e) => `${e.fromStage}>${e.toStage}`), ["Harvested>Processed", "Processed>Brokered", "Brokered>Sold", "Sold>Exported"]);
  assert.equal(entry(2).saleSource, "demo-manual");
  assert.equal(entry(0).saleSource, undefined);

  // each checkpoint verifies on its own, with every check passing
  for (const e of world.journal.entries) {
    const r = await verifyAdvance(world.chain.reader, world.ctx, e);
    assert.ok(r.ok, r.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join("; "));
  }
  // and so does the whole journey
  const j = await verifyJourney(world.chain.reader, world.ctx, world.lotName);
  assert.ok(j.ok, j.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join("; "));
  assert.deepEqual(j.steps.map((s) => s.stage), ["Harvested", "Processed", "Brokered", "Sold", "Exported"]);
  assert.deepEqual(j.steps.map((s) => s.role), ["estate", "factory", "broker", "auctioneer", "exporter"]);

  // the lot is now terminal
  world.logs.length = 0;
  assert.equal(await runAdvance(world.deps, opts("exporter", { note: "again" })), 1);
  assert.ok(logged(/final stage/));
});

test("each checkpoint's logged plan names the lot, the stage move, the wallet's own collateral and the validator result", async () => {
  await runAdvance(world.deps, opts("factory", { note: "CTC" }, { dryRun: true }));
  assert.ok(logged(/Harvested -> Processed/));
  assert.ok(logged(/The real validator accepted/));
  assert.ok(logged(/the factory's own/));
  assert.ok(logged(new RegExp(world.lotName)));
});

// ---- safety ---------------------------------------------------------------------------------------

test("--dry-run signs, journals and submits nothing", async () => {
  const before = world.chain.submitCount;
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "x" }, { dryRun: true })), 0);
  assert.equal(world.signs, 0);
  assert.equal(world.journal.entries.length, 0);
  assert.equal(world.chain.submitCount, before);
  assert.ok(logged(/Dry run: nothing was signed or submitted/));
});

test("declining the confirmation signs and submits nothing", async () => {
  world.deps.confirm = async () => false;
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "x" })), 1);
  assert.equal(world.signs, 0);
  assert.equal(world.journal.entries.length, 0);
});

test("the wrong role for the next stage is refused before anything is built", async () => {
  assert.equal(await runAdvance(world.deps, opts("broker", { note: "x" })), 1);
  assert.ok(logged(/only the factory can sign/));
  assert.equal(world.signs, 0);
  assert.equal(world.journal.entries.length, 0);
});

test("the estate is not an accepted checkpoint role", async () => {
  assert.equal(await runAdvance(world.deps, opts("estate" as any, { note: "x" })), 1);
  assert.ok(logged(/estate only mints/));
});

test("an unknown lot name stops with a clear message", async () => {
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "x" }, { lotName: "ee".repeat(32) })), 1);
  assert.ok(logged(/Could not read the lot from the chain/));
});

test("Sold without a sale is refused; with a sale it is recorded", async () => {
  await runAdvance(world.deps, opts("factory", { note: "" }));
  await runAdvance(world.deps, opts("broker", { note: "" }));
  world.logs.length = 0;
  assert.equal(await runAdvance(world.deps, opts("auctioneer", { note: "" })), 1);
  assert.ok(logged(/needs a sale/));
  assert.equal(world.chain.txs.length, 3); // mint + 2 checkpoints, nothing submitted for the refused one
});

test("a wallet without a separate collateral UTxO is told to run cardano:prepare, and nothing is built", async () => {
  const f = world.wallets.factory;
  for (const k of [...world.chain.unspent]) if (world.chain.all.get(k)!.address === f.addr) world.chain.unspent.delete(k);
  world.chain.addUtxo(f.addr, ada(500), "f9".repeat(32), 0); // one big UTxO, no collateral-sized one
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "" })), 1);
  assert.ok(logged(/cardano:prepare -- --role factory/));
  assert.equal(world.signs, 0);
});

test("the journal holds the signed transaction BEFORE submit (a crash after signing loses nothing)", async () => {
  world.deps.submit = async () => { throw new Error("process killed"); };
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "x" })), 2);
  assert.equal(world.journal.entries.length, 1);
  assert.equal(entry(0).status, "prepared");
  assert.equal(resolveTxHash(entry(0).signedTx), entry(0).txHash);
  assert.ok(logged(/do not advance this lot again first/));
});

// ---- pending, recovery, expiry -----------------------------------------------------------------------

test("a new checkpoint for a lot is refused while one is pending; --recover finishes it; nothing is auto-resubmitted", async () => {
  world.chain.autoMine = false;
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "CTC" })), 2); // submitted, not yet in a block
  assert.equal(entry(0).status, "submitted");
  const submits = world.chain.submitCount;

  world.logs.length = 0;
  assert.equal(await runAdvance(world.deps, opts("broker", { note: "x" })), 1); // refused: the factory one is pending
  assert.ok(logged(/NOT started/));
  assert.equal(world.chain.submitCount, submits, "no automatic resubmission");
  assert.equal(world.journal.entries.length, 1);

  world.chain.mine();
  world.logs.length = 0;
  const rc = await runAdvance(world.deps, opts(undefined, { note: "" }, { recover: true }));
  assert.equal(rc, 0, world.logs.join(" | "));
  assert.equal(entry(0).status, "confirmed");
  assert.ok(logged(/All checks passed/));
  // and now the next role can go
  world.chain.autoMine = true;
  assert.equal(await runAdvance(world.deps, opts("broker", { note: "Lot 42" })), 0);
});

test("a pending checkpoint for a DIFFERENT lot does not block this one", async () => {
  world.journal.entries.push({ ...({} as AdvanceEntry), txHash: "99".repeat(32), status: "submitted", lotName: "dd".repeat(32), ttlSlot: 10 ** 9, fromStage: "Harvested", toStage: "Processed", role: "factory" } as AdvanceEntry);
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "x" })), 0);
});

test("unknown submission result: exit 2, tx is kept; --recover alone does not resubmit; --recover --resubmit does", async () => {
  world.chain.failNextSubmit = "unknown";
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "CTC" })), 2);
  assert.equal(entry(0).status, "prepared");
  const n = world.chain.submitCount;

  assert.equal(await runAdvance(world.deps, opts(undefined, { note: "" }, { recover: true })), 2);
  assert.equal(world.chain.submitCount, n, "--recover alone never resubmits");

  world.logs.length = 0;
  assert.equal(await runAdvance(world.deps, opts(undefined, { note: "" }, { recover: true, resubmit: true })), 0);
  assert.equal(entry(0).status, "confirmed");
  const j = await verifyJourney(world.chain.reader, world.ctx, world.lotName);
  assert.ok(j.ok);
  assert.equal(j.steps.length, 2);
});

test("a TTL that passes without inclusion is proof of failure: the entry is abandoned and the lot is free again", async () => {
  world.chain.failNextSubmit = "unknown"; // never reaches the mempool
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "CTC" })), 2);
  world.chain.slot = entry(0).ttlSlot + 1;
  assert.equal(await runAdvance(world.deps, opts(undefined, { note: "" }, { recover: true })), 0);
  assert.equal(entry(0).status, "abandoned");
  world.chain.slot = 100;
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "CTC again" })), 0);
  assert.equal(world.journal.entries.filter((e) => e.status === "confirmed").length, 1);
});

test("a node rejection (4xx) is recorded as abandoned and leaves the lot unchanged", async () => {
  world.chain.failNextSubmit = "reject";
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "x" })), 1);
  assert.equal(entry(0).status, "abandoned");
  assert.match(entry(0).note ?? "", /rejected by the node/);
  assert.equal((await readLotState(world.chain.reader, world.ctx, world.lotName)).datum.stage, "Harvested");
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "x" })), 0);
});

test("a stale lot UTxO (someone else advanced it first) is rejected by the node, not by us pretending", async () => {
  // build against the current state, then let the chain move on before submit
  const real = world.deps.submit;
  world.deps.submit = async (tx) => {
    await runAdvanceWithFreshDeps();
    return real(tx);
  };
  async function runAdvanceWithFreshDeps() {
    const other = { ...world.deps, submit: real, journal: { read: () => ({ entries: [] }), write: () => {} }, confirm: async () => true };
    await runAdvance(other, opts("factory", { note: "winner of the race" }));
  }
  assert.equal(await runAdvance(world.deps, opts("factory", { note: "the loser" })), 1);
  assert.equal(entry(0).status, "abandoned");
  assert.equal((await readLotState(world.chain.reader, world.ctx, world.lotName)).datum.note, "winner of the race");
});

// ---- the strict lot reader ------------------------------------------------------------------------------

test("readLotState: exactly one holder, a decodable datum, matching name", async () => {
  const s = await readLotState(world.chain.reader, world.ctx, world.lotName);
  assert.equal(s.datum.stage, "Harvested");
  assert.equal(s.datum.holder, world.wallets.estate.pkh);
  await assert.rejects(readLotState(world.chain.reader, world.ctx, "ee".repeat(32)), /no UTxO at the LotTracker script address holds/);
  await assert.rejects(readLotState(world.chain.reader, world.ctx, "xyz"), /64 lowercase hex/);
  // two holders is an error, never a guess
  world.chain.addUtxo(world.script.scriptAddress, ada(3), "d9".repeat(32), 0, [{ unit: world.script.policyId + world.lotName, quantity: "1" }]);
  await assert.rejects(readLotState(world.chain.reader, world.ctx, world.lotName), /2 UTxOs/);
});

// ---- the verifiers can fail -----------------------------------------------------------------------------

test("verifyAdvance fails when the expectation is wrong (datum, role, previous state)", async () => {
  await runAdvance(world.deps, opts("factory", { note: "CTC" }));
  const e = entry(0);
  const ok = await verifyAdvance(world.chain.reader, world.ctx, e);
  assert.ok(ok.ok);
  const bad = async (patch: Partial<AdvanceEntry>, re: RegExp) => {
    const r = await verifyAdvance(world.chain.reader, world.ctx, { ...e, ...patch });
    assert.ok(!r.ok);
    assert.ok(r.checks.some((c) => !c.ok && re.test(c.name)), `expected a failing check matching ${re}; failing: ${r.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`);
  };
  await bad({ datum: { ...e.datum, note: "something else" } }, /datum equals the datum we submitted/);
  await bad({ oldDatum: { ...e.oldDatum, weightKg: 5 } }, /previous datum/);
  await bad({ role: "broker" }, /holder is the registered broker key|signed by the right role/);
  await bad({ lotInput: { txHash: "12".repeat(32), outputIndex: 0 } }, /spent the expected lot UTxO/);
  await bad({ collateral: { txHash: "12".repeat(32), outputIndex: 0 } }, /collateral/);
  const none = await verifyAdvance(world.chain.reader, world.ctx, { ...e, txHash: "34".repeat(32) });
  assert.ok(!none.ok);
});

/** An evaluator that approves anything, to put an INVALID transaction into history (the real validator would refuse it). */
const rubberStamp: IEvaluator = { evaluateTx: async () => [{ index: 0, tag: "SPEND", budget: { mem: 1_000_000, steps: 500_000_000 } }] as any };

test("verifyJourney flags a history that skips a stage (a tx the validator would never have allowed)", async () => {
  const lot = (await readLotState(world.chain.reader, world.ctx, world.lotName)).utxo;
  const b = world.wallets.broker;
  const skipped: LotDatumFields = { ...(await readLotState(world.chain.reader, world.ctx, world.lotName)).datum, stage: "Brokered", holder: b.pkh };
  const builder = new MeshTxBuilder({ evaluator: rubberStamp });
  builder.setCostModels(COST_MODELS);
  builder.spendingPlutusScriptV3().txIn(lot.input.txHash, lot.input.outputIndex, lot.output.amount, lot.output.address, 0)
    .txInInlineDatumPresent().txInRedeemerValue(dataToCbor(advanceRedeemer()), "CBOR").txInScript(world.script.appliedCode)
    .txOut(world.script.scriptAddress, [{ unit: world.script.policyId + world.lotName, quantity: "1" }, { unit: "lovelace", quantity: ada(4) }])
    .txOutInlineDatumValue(lotDatumCbor(skipped), "CBOR")
    .requiredSignerHash(b.pkh)
    .txInCollateral("b2".repeat(32).slice(0, 64), 0, [{ unit: "lovelace", quantity: ada(5) }], b.addr)
    .changeAddress(b.addr)
    .selectUtxosFrom((await world.chain.reader.addressUtxos(b.addr)).filter((u) => u.output.amount[0].quantity === ada(50)));
  const unsigned = await builder.complete();
  world.chain.apply(resolveTxHash(unsigned), unsigned);

  const j = await verifyJourney(world.chain.reader, world.ctx, world.lotName);
  assert.ok(!j.ok);
  assert.ok(j.checks.some((c) => !c.ok && /one stage forward/.test(c.name)), j.checks.filter((c) => !c.ok).map((c) => c.name).join(", "));
});

test("CHECKPOINT_ROLES are exactly the four non-estate roles", () => {
  assert.deepEqual([...CHECKPOINT_ROLES], ["factory", "broker", "auctioneer", "exporter"]);
});
