// D5, offline: the negative-proof library run at EVERY stage against the REAL compiled validator (Scalus).
// For each stage the untampered control must be accepted and every tampered case refused by the validator
// itself. This is the same code the on-chain `cardano:negative` command runs against Blockfrost, so a
// green matrix here means the on-chain run is testing something real.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  MeshWallet, deserializeAddress, type IEvaluator, type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, ROLES, type Blueprint, type DerivedScript, type Registry, type RoleName } from "../../src/lib/cardano/script";
import { lotDatumCbor, type LotDatumFields } from "../../src/lib/cardano/codecs";
import { casesFor, classifyEvaluationError, evaluateCase, runNegativeProofs, type Actor, type TamperContext } from "../../src/lib/cardano/tamperTx";
import { STAGES, type Stage } from "../../src/lib/types";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const ada = (n: number) => String(n * 1_000_000);

const KNOWN: UTxO[] = [];
const scalus = new OfflineEvaluatorScalus({ fetchUTxOs: async () => { throw new Error("offline test tried to fetch from chain"); } } as any, "preprod", undefined, COST_MODELS);
const evaluator: IEvaluator = { evaluateTx: (tx, extra, chained) => scalus.evaluateTx(tx, [...(extra ?? []), ...KNOWN], chained) };

type W = { addr: string; pkh: string };
let wallets: Record<RoleName, W>;
let script: DerivedScript;
let otherScript: DerivedScript;
let actors: Record<RoleName, Actor>;

const known = (u: UTxO) => { KNOWN.push(u); return u; };
const plain = (address: string, lovelace: string, hash: string): UTxO =>
  known({ input: { txHash: hash.repeat(32).slice(0, 64), outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: lovelace }] } });

before(async () => {
  const entries = await Promise.all(ROLES.map(async (r) => {
    const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    await w.init();
    const addr = await w.getChangeAddress();
    return [r, { addr, pkh: deserializeAddress(addr).pubKeyHash }] as const;
  }));
  wallets = Object.fromEntries(entries) as Record<RoleName, W>;
  const reg: Registry = Object.fromEntries(ROLES.map((r) => [r, [wallets[r].pkh]])) as Registry;
  script = deriveScript(lotTrackerCode(bp), reg);
  otherScript = deriveScript(lotTrackerCode(bp), { ...reg, exporter: ["12".repeat(28)] });
  actors = Object.fromEntries(ROLES.map((r, i) => [r, {
    address: wallets[r].addr, pkh: wallets[r].pkh,
    collateral: plain(wallets[r].addr, ada(5), `b${i}`),
    spendable: [plain(wallets[r].addr, ada(50), `c${i}`)],
  }])) as Record<RoleName, Actor>;
});

const holderOf = (s: Stage): RoleName => ({ Harvested: "estate", Processed: "factory", Brokered: "broker", Sold: "auctioneer", Exported: "exporter" } as const)[s];
const SALE = { winner: "buyer-7", priceLkr: 1450, auctionId: "auction-1" };

const datumAt = (stage: Stage, lotName: string): LotDatumFields => ({
  lotName, estate: wallets.estate.pkh, region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20),
  stage, holder: wallets[holderOf(stage)].pkh, note: "", sale: stage === "Sold" || stage === "Exported" ? SALE : null,
});

const lotUtxo = (d: LotDatumFields, hash: string): UTxO =>
  known({
    input: { txHash: hash.repeat(32).slice(0, 64), outputIndex: 0 },
    output: { address: script.scriptAddress, amount: [{ unit: "lovelace", quantity: ada(4) }, { unit: script.policyId + d.lotName, quantity: "1" }], plutusData: lotDatumCbor(d) },
  });

function ctxAt(stage: Stage, withSecond = true): TamperContext {
  const datum = datumAt(stage, "ab".repeat(32));
  const second = datumAt(stage, "cd".repeat(32));
  return {
    appliedCode: script.appliedCode, policyId: script.policyId, scriptAddress: script.scriptAddress, otherScriptAddress: otherScript.scriptAddress,
    lot: lotUtxo(datum, "71"), datum, actors,
    secondLot: withSecond ? { utxo: lotUtxo(second, "72"), datum: second } : undefined,
    evaluator, costModels: COST_MODELS,
  };
}

// ---- the matrix ---------------------------------------------------------------------------------

for (const stage of STAGES) {
  test(`at ${stage}: ${stage === "Exported" ? "every attempt on the terminal lot is refused" : "the control is accepted and every tampered checkpoint is refused by the validator"}`, async () => {
    const ctx = ctxAt(stage);
    const report = await runNegativeProofs(ctx);
    const bad = report.results.filter((r) => r.verdict !== "PASS");
    assert.deepEqual(bad.map((r) => `${r.id}: ${r.outcome.kind} ${"detail" in r.outcome ? r.outcome.detail : ""}`), [], "every case must be a clean PASS");
    assert.ok(report.ok);
    assert.equal(report.skipped.length, 0);
    if (stage === "Exported") {
      assert.equal(report.nextStage, null);
      assert.ok(!report.results.some((r) => r.group === "control"), "a terminal lot has no valid next step, so no control");
      assert.ok(report.results.length >= 2);
    } else {
      assert.equal(report.results.filter((r) => r.group === "control").length, 1);
      assert.ok(report.results.length >= 20, `only ${report.results.length} cases`);
    }
  });
}

test("each applicable group appears at the stages where it makes sense", () => {
  const groups = (s: Stage) => new Set(casesFor(ctxAt(s)).cases.map((c) => c.group));
  for (const s of ["Harvested", "Processed", "Brokered", "Sold"] as Stage[])
    for (const g of ["control", "wrong-role", "wrong-order", "origin", "sale", "output-shape", "double-input"])
      assert.ok(groups(s).has(g as any), `${s} is missing group ${g}`);
  assert.ok(!groups("Harvested").has("terminal"));
  assert.deepEqual([...groups("Exported")], ["terminal"]);
  // skipping needs two more stages; backwards needs a previous one
  const ids = (s: Stage) => casesFor(ctxAt(s)).cases.map((c) => c.id);
  assert.ok(ids("Harvested").includes("skip-stage") && !ids("Harvested").includes("backwards"));
  assert.ok(!ids("Sold").includes("skip-stage") && ids("Sold").includes("backwards"));
  assert.ok(ids("Sold").includes("rewrite-sale") && ids("Brokered").includes("sold-zero-price") && ids("Harvested").includes("sneak-sale"));
  assert.ok(!ids("Harvested").includes("sold-zero-price"));
});

test("a case whose signer wallet is not prepared is skipped and reported, never run with a stand-in", () => {
  const ctx = ctxAt("Harvested");
  const partial = { ...ctx, actors: { factory: actors.factory } };
  const { cases, skipped } = casesFor(partial);
  assert.ok(cases.length > 0 && cases.every((c) => c.spec.signer === "factory"));
  assert.ok(skipped.some((s) => s.id === "wrong-role-broker" && /no prepared broker wallet/.test(s.why)));
});

test("the two-script-inputs case needs a second lot in the SAME stage", () => {
  assert.ok(!casesFor(ctxAt("Harvested", false)).cases.some((c) => c.id === "two-script-inputs"));
  const ctx = ctxAt("Harvested");
  const other = datumAt("Processed", "cd".repeat(32));
  assert.ok(!casesFor({ ...ctx, secondLot: { utxo: lotUtxo(other, "73"), datum: other } }).cases.some((c) => c.id === "two-script-inputs"));
  assert.ok(!casesFor({ ...ctx, secondLot: { utxo: ctx.lot, datum: ctx.datum } }).cases.some((c) => c.id === "two-script-inputs"), "the lot itself is not a second lot");
});

// ---- honesty of the verdicts -----------------------------------------------------------------------

test("a control that is NOT accepted is reported as a failure, not as proof", async () => {
  // spend a lot the evaluator cannot resolve: the control fails for a harness reason
  const ctx = ctxAt("Harvested");
  const ghost = { ...ctx.lot, input: { txHash: "9e".repeat(32), outputIndex: 0 } }; // never registered in KNOWN
  const r = await evaluateCase({ ...ctx, lot: ghost }, casesFor(ctx).cases.find((c) => c.id === "control")!);
  assert.notEqual(r.verdict, "PASS");
});

test("an accepted tampered case would be a FAIL (the validator let a bad tx through)", async () => {
  const ctx = ctxAt("Harvested");
  const control = casesFor(ctx).cases.find((c) => c.id === "control")!;
  const r = await evaluateCase(ctx, { ...control, id: "pretend-bad", group: "origin", expect: "refused" });
  assert.equal(r.outcome.kind, "accepted");
  assert.equal(r.verdict, "FAIL");
});

test("evaluation errors are only evidence when they are genuine script failures", () => {
  assert.equal(classifyEvaluationError('Evaluate redeemers failed: Tx evaluation failed: {"message":"Error evaluated\\nat :1:0","logs":[]} For txHex: 84a7'), "validator");
  assert.equal(classifyEvaluationError('Tx evaluation failed: {"message":"Builtin error: TailList ..."}'), "validator");
  assert.equal(classifyEvaluationError('{"EvaluationFailure":{"ScriptFailures":{"spend:0":[{"validatorFailed":{"error":"x","traces":[]}}]}}}'), "validator");
  assert.equal(classifyEvaluationError('{"EvaluationFailure":{"UnknownInputs":[{"txId":"ab","index":0}]}}'), "ledger-or-harness");
  assert.equal(classifyEvaluationError("offline test tried to fetch from chain"), "ledger-or-harness");
  assert.equal(classifyEvaluationError("Evaluate redeemers failed: Error serializing outputs: Invalid address format, addr_test1x"), "ledger-or-harness");
  assert.equal(classifyEvaluationError("Request failed with status code 429"), "ledger-or-harness");
  assert.equal(classifyEvaluationError("network error (ECONNRESET)"), "ledger-or-harness");
  // numbers inside a genuine script refusal (budgets contain "429", "404", "500", ...) are not error codes
  assert.equal(classifyEvaluationError('Tx evaluation failed: {"message":"Error evaluated\\nspent budget: { mem: 0.210429, cpu: 404.500429 }\\nlogs: ","logs":[]}'), "validator");
  assert.equal(classifyEvaluationError('Request failed with status code 503 Error evaluated'), "ledger-or-harness");
});

test("the module never exposes a signed or unsigned transaction (evaluation only)", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../src/lib/cardano/tamperTx.ts"), "utf8");
  assert.ok(!/signTx|submitTx|\.submit\(|loadMnemonic|MeshWallet/.test(src.replace(/\/\/.*$/gm, "")), "tamperTx.ts must not sign or submit");
  const cli = fs.readFileSync(path.resolve(__dirname, "../../scripts/cardano/negative.ts"), "utf8");
  assert.ok(!/signTx|submitTx|\.submit\(|loadMnemonic|MeshWallet/.test(cli.replace(/\/\/.*$/gm, "")), "negative.ts must not sign or submit");
});
