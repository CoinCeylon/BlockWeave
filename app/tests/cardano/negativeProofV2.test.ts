// The v2 negative-proof machinery (the same code `cardano:negative-v2` runs against Preprod), exercised offline against
// the REAL compiled v2 validator. The point is that the proof CAN FAIL: with an evaluator that accepts everything, or one
// that is unreachable, or a refused control, it must say NOT PROVEN.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST, MeshWallet, deserializeAddress, type IEvaluator, type UTxO } from "@meshsdk/core";
import { OfflineEvaluatorScalus } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, type Blueprint, type DerivedScript, type Registry } from "../../src/lib/cardano/script";
import { lotDatumV2Cbor } from "../../src/lib/cardano/v2/codecs";
import { mutationsForTransition, terminalMutations } from "../../src/lib/cardano/v2/mutations";
import { evaluateMutation, expectedOutcome, runNegativeProofsV2, summarize, type CaseResultV2, type Funder, type NegativeEnvV2 } from "../../src/lib/cardano/v2/negativeProof";
import type { LotDatumV2 } from "../../src/lib/cardano/v2/types";
import { exported as fxExported, harvested as fxHarvested, processed as fxProcessed, brokered as fxBrokered, sold as fxSold } from "./v2Fixtures";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.v2.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const KNOWN: UTxO[] = [];
const noFetch: any = { fetchUTxOs: async () => { throw new Error("offline test tried to fetch from chain"); } };
const scalus = new OfflineEvaluatorScalus(noFetch, "preprod", undefined, COST_MODELS);
const realEvaluator: IEvaluator = { evaluateTx: (tx, extra, chained) => scalus.evaluateTx(tx, [...(extra ?? []), ...KNOWN], chained) };
const acceptAll: IEvaluator = { evaluateTx: async () => [{ tag: "SPEND", index: 0, budget: { mem: 1000, steps: 1000 } }] as any };
const unreachable: IEvaluator = { evaluateTx: async () => { throw new Error("Blockfrost: status code 503 Service Unavailable"); } };

type W = { addr: string; pkh: string };
const mk = async (): Promise<W> => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  return { addr, pkh: deserializeAddress(addr).pubKeyHash };
};
let n = 0;
const known = (u: UTxO) => { KNOWN.push(u); return u; };
const walletUtxo = (address: string, lovelace: number): UTxO => known({ input: { txHash: (++n).toString(16).padStart(2, "0").repeat(32).slice(0, 64), outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: String(lovelace * 1_000_000) }] } });

let estate: W, factory: W, broker: W, auctioneer: W, exporter: W, stranger: W;
let script: DerivedScript;
let registry: Registry;
let roleKeys: Record<"estate" | "factory" | "broker" | "auctioneer" | "exporter", string>;
const holder = () => ({ Harvested: estate, Processed: factory, Brokered: broker, Sold: auctioneer, Exported: exporter });
const real = (d: LotDatumV2): LotDatumV2 => ({ ...d, estate: estate.pkh, holder: holder()[d.stage].pkh });

before(async () => {
  [estate, factory, broker, auctioneer, exporter, stranger] = await Promise.all([mk(), mk(), mk(), mk(), mk(), mk()]);
  registry = { estate: [estate.pkh], factory: [factory.pkh], broker: [broker.pkh], auctioneer: [auctioneer.pkh], exporter: [exporter.pkh] };
  roleKeys = { estate: estate.pkh, factory: factory.pkh, broker: broker.pkh, auctioneer: auctioneer.pkh, exporter: exporter.pkh };
  script = deriveScript(lotTrackerCode(bp), registry);
});

function env(old: LotDatumV2, evaluator: IEvaluator = realEvaluator): NegativeEnvV2 {
  const lot = known({
    input: { txHash: (++n + 100).toString(16).padStart(2, "0").repeat(32).slice(0, 64), outputIndex: 0 },
    output: { address: script.scriptAddress, amount: [{ unit: "lovelace", quantity: "10000000" }, { unit: script.policyId + old.lotName, quantity: "1" }], plutusData: lotDatumV2Cbor(old, { unchecked: true }) },
  });
  const funder: Funder = { address: factory.addr, collateral: walletUtxo(factory.addr, 5), spendable: [walletUtxo(factory.addr, 50)] };
  return { appliedCode: script.appliedCode, policyId: script.policyId, scriptAddress: script.scriptAddress, registry, lot, funder, evaluator, costModels: COST_MODELS, nowMs: Date.UTC(2026, 10, 26) };
}

const processedCases = (old = real(fxHarvested()), valid = real(fxProcessed())) => mutationsForTransition({ old, valid, signerPkh: factory.pkh, roleKeys, strangerPkh: stranger.pkh });

test("the generated cases: control first, unique ids and labels, a real spread of fields, signers, headers, digests and shapes", () => {
  const steps: [LotDatumV2, LotDatumV2, string][] = [
    [real(fxHarvested()), real(fxProcessed()), factory.pkh], [real(fxProcessed()), real(fxBrokered()), broker.pkh],
    [real(fxBrokered()), real(fxSold()), auctioneer.pkh], [real(fxSold()), real(fxExported()), exporter.pkh],
  ];
  for (const [old, valid, signer] of steps) {
    const cases = mutationsForTransition({ old, valid, signerPkh: signer, roleKeys, strangerPkh: stranger.pkh });
    assert.equal(cases[0].group, "control");
    assert.equal(new Set(cases.map((c) => c.id)).size, cases.length, "ids are unique");
    assert.equal(new Set(cases.map((c) => c.label)).size, cases.length, "labels are unique");
    const groups = new Set(cases.map((c) => c.group));
    for (const g of ["control", "field", "who-signs", "header", "digest", "stage", "group-shape"]) assert.ok(groups.has(g as never), `${valid.stage}: has ${g} cases`);
    assert.ok(cases.length >= 60, `${valid.stage}: ${cases.length} cases`);
    assert.equal(groups.has("sale-source"), valid.stage === "Sold");
    // none of the non-control cases is the valid datum itself
    for (const c of cases.slice(1)) assert.notDeepEqual(JSON.parse(JSON.stringify(c.next, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))), JSON.parse(JSON.stringify(valid, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))), c.label);
  }
  assert.throws(() => mutationsForTransition({ old: real(fxHarvested()), valid: real(fxHarvested()), signerPkh: estate.pkh, roleKeys, strangerPkh: stranger.pkh }), /never enters Harvested/);
  assert.throws(() => terminalMutations(real(fxSold()), roleKeys, stranger.pkh), /Exported/);
});

test("the specification says the control is accepted and most defects are refused", () => {
  const e = env(real(fxHarvested()));
  const cases = processedCases();
  assert.equal(expectedOutcome(e, cases[0]), "accepted");
  const refused = cases.filter((c) => expectedOutcome(e, c) === "refused").length;
  assert.ok(refused >= cases.length * 0.6, `${refused} of ${cases.length} should be refused`);
});

test("PROVEN: against the real validator the control is accepted and every defect is refused as the specification says", async () => {
  const e = env(real(fxHarvested()));
  const cases = processedCases();
  const report = await runNegativeProofsV2(e, cases);
  const wrong = report.results.filter((r) => r.verdict !== "PASS").map((r) => `${r.verdict} ${r.label} -> ${r.outcome.kind}`);
  assert.deepEqual(wrong, []);
  assert.equal(report.controlOk, true);
  assert.equal(report.ok, true);
  assert.equal(report.results.length, cases.length);
  assert.ok(report.refused >= 40 && report.accepted >= 1, `accepted ${report.accepted}, refused ${report.refused}`);
});

test("PROVEN on an Exported lot: nothing may follow the final stage", async () => {
  const e = env(real(fxExported()));
  const report = await runNegativeProofsV2(e, terminalMutations(real(fxExported()), roleKeys, stranger.pkh));
  assert.equal(report.controlOk, null, "a terminal lot has no control");
  assert.equal(report.refused, 3);
  assert.equal(report.ok, true);
});

test("the proof CAN FAIL: an evaluator that accepts everything makes the refusal cases FAIL and the proof NOT PROVEN", async () => {
  const e = env(real(fxHarvested()), acceptAll);
  const report = await runNegativeProofsV2(e, processedCases().slice(0, 12));
  assert.equal(report.controlOk, true);
  assert.ok(report.fail > 0, "defects the specification refuses were accepted by the (fake) chain");
  assert.equal(report.ok, false);
});

test("the proof CAN FAIL: an unreachable evaluator gives INCONCLUSIVE, never a pass for a refusal", async () => {
  const e = env(real(fxHarvested()), unreachable);
  const report = await runNegativeProofsV2(e, processedCases().slice(0, 6));
  assert.equal(report.inconclusive, 6);
  assert.equal(report.refused, 0);
  assert.equal(report.ok, false);
});

test("the proof CAN FAIL: a refused control means the refusals prove nothing", async () => {
  // the lot is really at Processed, but the control is built for Harvested -> Processed: the validator refuses it
  const e = env(real(fxProcessed()));
  const r = await evaluateMutation(e, processedCases()[0]);
  assert.equal(r.outcome.kind, "refused-by-validator");
  const rep = summarize([r, { ...r, id: "x", group: "field", expect: "refused", verdict: "PASS" } as CaseResultV2]);
  assert.equal(rep.controlOk, false);
  assert.equal(rep.ok, false);
});

test("evaluation only: the module has no signing or submission code and never touches a mnemonic", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../src/lib/cardano/v2/negativeProof.ts"), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.ok(!/signTx|submitTx|submit\(|MeshWallet|mnemonic|loadMnemonic/i.test(src));
  const cli = fs.readFileSync(path.resolve(__dirname, "../../scripts/cardano/negative-v2.ts"), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.ok(!/signTx|submitTx|signWith|loadMnemonic|MeshWallet/.test(cli));
});
