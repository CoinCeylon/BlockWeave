// D4 checkpoint transactions, evaluated OFFLINE by the REAL compiled validator (Scalus).
// Positive path for every stage, then a long list of tampered transactions that the validator
// itself must refuse. Each negative has a control (the same hand-built tx with nothing tampered is
// accepted), and each is asserted to fail for the right reason: a real evaluation failure, never a
// harness error such as an unresolvable input.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  MeshTxBuilder, MeshWallet, deserializeAddress, resolveTxHash, type IEvaluator, type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus, deserializeTx } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, type Blueprint, type DerivedScript, type Registry } from "../../src/lib/cardano/script";
import {
  ADVANCE_LIMITS, assertAdvanceTxSafe, buildAdvanceTx, advanceViolations, nextDatum, nextStageOf, roleForStage,
  type AdvanceParams, type BuiltAdvance, type CheckpointRole,
} from "../../src/lib/cardano/advanceTx";
import { advanceRedeemer, dataToCbor, decodeLotDatum, lotDatumCbor, stageData, utf8Hex, type LotDatumFields } from "../../src/lib/cardano/codecs";
import { byteString, conStr0, conStr1, integer } from "@meshsdk/core";
import type { Stage } from "../../src/lib/types";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];

const noFetch: any = { fetchUTxOs: async () => { throw new Error("offline test tried to fetch from chain"); } };
const scalus = new OfflineEvaluatorScalus(noFetch, "preprod", undefined, COST_MODELS);
// The builder does not hand fully-specified inputs to the evaluator, so every UTxO the tests create is resolvable here.
const KNOWN: UTxO[] = [];
const evaluator: IEvaluator = { evaluateTx: (tx, extra, chained) => scalus.evaluateTx(tx, [...(extra ?? []), ...KNOWN], chained) };

type W = { w: MeshWallet; addr: string; pkh: string };
const mk = async (): Promise<W> => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  return { w, addr, pkh: deserializeAddress(addr).pubKeyHash };
};
const ada = (n: number) => String(n * 1_000_000);
const known = (u: UTxO) => { KNOWN.push(u); return u; };
const wallet = (address: string, lovelace: string, hash: string, i = 0, extra: UTxO["output"]["amount"] = []): UTxO =>
  known({ input: { txHash: hash.repeat(32).slice(0, 64), outputIndex: i }, output: { address, amount: [{ unit: "lovelace", quantity: lovelace }, ...extra] } });

let estate: W, factory: W, broker: W, auctioneer: W, exporter: W, stranger: W;
let script: DerivedScript;
let otherScript: DerivedScript; // a different registry: a real script address that is not the lot's

/**
 * Datum CBOR WITHOUT the off-chain guards in codecs.ts (which refuse a non-positive price). Used so the
 * negatives exercise the VALIDATOR's own price rule instead of stopping at our encoder.
 */
const looseDatumCbor = (d: LotDatumFields): string => {
  const sale = d.sale === null ? conStr1([]) : conStr0([conStr0([byteString(utf8Hex(d.sale.winner)), integer(d.sale.priceLkr), byteString(utf8Hex(d.sale.auctionId))])]);
  return dataToCbor(conStr0([
    byteString(d.lotName), byteString(d.estate), byteString(utf8Hex(d.region)), byteString(utf8Hex(d.grade)),
    integer(d.weightKg), integer(d.harvestDate), stageData(d.stage), byteString(d.holder), byteString(utf8Hex(d.note)), sale,
  ]));
};
const roles = () => ({ factory, broker, auctioneer, exporter } as Record<CheckpointRole, W>);

const LOT_NAME = "ab".repeat(32);
const OTHER_LOT_NAME = "cd".repeat(32);
const SALE = { winner: "buyer-7", priceLkr: 1450, auctionId: "auction-1" };

const datumAt = (stage: Stage, over: Partial<LotDatumFields> = {}): LotDatumFields => {
  const holder = { Harvested: estate, Processed: factory, Brokered: broker, Sold: auctioneer, Exported: exporter }[stage].pkh;
  const sale = stage === "Sold" || stage === "Exported" ? SALE : null;
  return {
    lotName: LOT_NAME, estate: estate.pkh, region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200,
    harvestDate: Date.UTC(2026, 10, 20), stage, holder, note: "", sale, ...over,
  };
};

/** A lot sitting at the script with `d` as its inline datum. */
const lotUtxo = (d: LotDatumFields, hash = "11", i = 0, lovelace = ada(4)): UTxO =>
  known({
    input: { txHash: hash.repeat(32).slice(0, 64), outputIndex: i },
    output: {
      address: script.scriptAddress,
      amount: [{ unit: "lovelace", quantity: lovelace }, { unit: script.policyId + d.lotName, quantity: "1" }],
      plutusData: lotDatumCbor(d),
    },
  });

function paramsFor(role: CheckpointRole, lot: UTxO, advance: AdvanceParams["advance"] = { note: "" }): AdvanceParams {
  const r = roles()[role];
  return {
    appliedCode: script.appliedCode, policyId: script.policyId, scriptAddress: script.scriptAddress,
    role, roleAddress: r.addr, rolePkh: r.pkh, lot,
    collateral: wallet(r.addr, ada(5), "bb", 0),
    spendable: [wallet(r.addr, ada(50), "cc", 1)],
    advance, evaluator, costModels: COST_MODELS, nowMs: Date.UTC(2026, 10, 26),
  };
}

before(async () => {
  [estate, factory, broker, auctioneer, exporter, stranger] = await Promise.all([mk(), mk(), mk(), mk(), mk(), mk()]);
  const reg: Registry = { estate: [estate.pkh], factory: [factory.pkh], broker: [broker.pkh], auctioneer: [auctioneer.pkh], exporter: [exporter.pkh] };
  script = deriveScript(lotTrackerCode(bp), reg);
  otherScript = deriveScript(lotTrackerCode(bp), { ...reg, exporter: [stranger.pkh] });
  assert.notEqual(otherScript.scriptAddress, script.scriptAddress);
});

const arr = (x: any): any[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values()));

/** The new lot UTxO a built tx creates, registered so the next stage can spend it. */
function continuingUtxo(b: BuiltAdvance): UTxO {
  const outs = arr((deserializeTx(b.unsignedTx).body() as any).outputs());
  const i = outs.findIndex((o) => o.address().toBech32() === script.scriptAddress);
  return known({
    input: { txHash: b.txHash, outputIndex: i },
    output: {
      address: script.scriptAddress,
      amount: [{ unit: "lovelace", quantity: String(outs[i].amount().coin()) }, { unit: b.assetUnit, quantity: "1" }],
      plutusData: outs[i].datum().asInlineData().toCbor(),
    },
  });
}

// ---- pure rules --------------------------------------------------------------------------------

test("stage order and signing roles", () => {
  assert.equal(nextStageOf("Harvested"), "Processed");
  assert.equal(nextStageOf("Sold"), "Exported");
  assert.equal(nextStageOf("Exported"), null);
  assert.deepEqual(["Processed", "Brokered", "Sold", "Exported"].map((s) => roleForStage(s as Stage)), ["factory", "broker", "auctioneer", "exporter"]);
});

test("nextDatum: one step forward, holder is the signer, origin untouched, sale rules", () => {
  const n = nextDatum(datumAt("Harvested"), factory.pkh, { note: "CTC" });
  assert.equal(n.stage, "Processed");
  assert.equal(n.holder, factory.pkh);
  assert.equal(n.note, "CTC");
  assert.equal(n.sale, null);
  assert.deepEqual(advanceViolations(datumAt("Harvested"), n, factory.pkh), []);
  assert.throws(() => nextDatum(datumAt("Brokered"), auctioneer.pkh, { note: "" }), /needs a sale/);
  assert.throws(() => nextDatum(datumAt("Brokered"), auctioneer.pkh, { note: "", sale: { ...SALE, priceLkr: 0 } }), /positive/);
  assert.throws(() => nextDatum(datumAt("Brokered"), auctioneer.pkh, { note: "", sale: { ...SALE, priceLkr: 1.5 } }), /positive whole/);
  assert.throws(() => nextDatum(datumAt("Brokered"), auctioneer.pkh, { note: "", sale: { ...SALE, winner: " " } }), /winner/);
  assert.throws(() => nextDatum(datumAt("Processed"), broker.pkh, { note: "", sale: SALE }), /only be recorded at the Sold/);
  assert.throws(() => nextDatum(datumAt("Exported"), exporter.pkh, { note: "" }), /final stage/);
  assert.throws(() => nextDatum(datumAt("Harvested"), factory.pkh, { note: "x".repeat(999) }), /note is/);
  // the sale is carried forward unchanged into Exported
  assert.deepEqual(nextDatum(datumAt("Sold"), exporter.pkh, { note: "HAM" }).sale, SALE);
});

test("advanceViolations lists every broken rule", () => {
  const old = datumAt("Harvested");
  assert.ok(advanceViolations(old, { ...old, stage: "Brokered", holder: broker.pkh }, broker.pkh).some((m) => /stage must move/.test(m)));
  assert.ok(advanceViolations(old, { ...old, stage: "Processed", holder: factory.pkh, weightKg: 1 }, factory.pkh).some((m) => /origin fields/.test(m)));
  assert.ok(advanceViolations(old, { ...old, stage: "Processed", holder: broker.pkh }, factory.pkh).some((m) => /holder/.test(m)));
  assert.ok(advanceViolations(datumAt("Brokered"), { ...datumAt("Brokered"), stage: "Sold", holder: auctioneer.pkh, sale: null }, auctioneer.pkh).some((m) => /price/.test(m)));
  assert.ok(advanceViolations(datumAt("Exported"), datumAt("Exported"), exporter.pkh).some((m) => /final/.test(m)));
});

// ---- positive: every stage, evaluated by the real validator ------------------------------------

test("all four checkpoints in order: real validator accepts each, tx is exactly what we intended", async () => {
  let lot = lotUtxo(datumAt("Harvested"));
  const hashes = new Set<string>();
  for (const [role, stage, adv] of [
    ["factory", "Processed", { note: "CTC, 1180 kg" }],
    ["broker", "Brokered", { note: "Lot 42" }],
    ["auctioneer", "Sold", { note: "", sale: SALE }],
    ["exporter", "Exported", { note: "HAM, container 7" }],
  ] as const) {
    const b = await buildAdvanceTx(paramsFor(role, lot, adv));
    assert.equal(b.toStage, stage);
    assert.equal(b.role, role);
    assert.equal(b.lotName, LOT_NAME);
    assert.ok(b.fee > 150_000n && b.fee < ADVANCE_LIMITS.maxFeeLovelace, `fee ${b.fee}`);
    hashes.add(b.txHash);

    // read it back from the serialised transaction
    const body: any = deserializeTx(b.unsignedTx).body();
    const outs = arr(body.outputs());
    const cont = outs.filter((o) => o.address().toBech32() === script.scriptAddress);
    assert.equal(cont.length, 1);
    assert.equal(cont[0].amount().multiasset().get(b.assetUnit), 1n);
    const d = decodeLotDatum(cont[0].datum().asInlineData().toCbor());
    assert.deepEqual(d, b.datum);
    assert.equal(d.stage, stage);
    assert.equal(d.holder, roles()[role].pkh);
    assert.equal(d.region, "Nuwara Eliya");
    assert.deepEqual(arr(body.requiredSigners()).map((h: any) => String(h.toCore())), [roles()[role].pkh]);
    assert.equal(arr(body.collateral()).length, 1);
    lot = continuingUtxo(b);
  }
  assert.equal(hashes.size, 4);
  assert.equal(decodeLotDatum(lot.output.plutusData!).stage, "Exported");
  assert.deepEqual(decodeLotDatum(lot.output.plutusData!).sale, SALE);
});

test("the role wallet signs it, and signing does not change the transaction id", async () => {
  const b = await buildAdvanceTx(paramsFor("factory", lotUtxo(datumAt("Harvested"))));
  const signed = await factory.w.signTx(b.unsignedTx, true);
  assert.equal(resolveTxHash(signed), b.txHash);
  assert.notEqual(signed, b.unsignedTx);
});

test("the unsigned tx names the role as the only required signer and uses that wallet's own collateral, unspent", async () => {
  const p = paramsFor("broker", lotUtxo(datumAt("Processed")));
  const b = await buildAdvanceTx(p);
  const body: any = deserializeTx(b.unsignedTx).body();
  assert.deepEqual(arr(body.requiredSigners()).map((h: any) => String(h.toCore())), [broker.pkh]);
  const col = arr(body.collateral());
  assert.equal(`${col[0].transactionId()}#${col[0].index()}`, `${p.collateral.input.txHash}#0`);
  const ins = arr(body.inputs()).map((i: any) => `${i.transactionId()}#${i.index()}`);
  assert.ok(!ins.includes(`${p.collateral.input.txHash}#0`));
  assert.ok(ins.includes(`${p.lot.input.txHash}#0`));
});

test("a larger note makes the continuing output carry enough ADA (min-ADA grows with the datum)", async () => {
  const lot = lotUtxo(datumAt("Harvested"), "12", 0, ada(3)); // just the legacy minimum
  const b = await buildAdvanceTx(paramsFor("factory", lot, { note: "n".repeat(256) }));
  assert.ok(b.lockedLovelace >= 3_000_000n);
  assert.ok(b.lockedLovelace < 6_000_000n);
});

// ---- negative: our own input checks -----------------------------------------------------------

test("rejects the wrong role for the next stage", async () => {
  await assert.rejects(buildAdvanceTx(paramsFor("broker", lotUtxo(datumAt("Harvested")))), /must be signed by the factory, not the broker/);
  await assert.rejects(buildAdvanceTx(paramsFor("exporter", lotUtxo(datumAt("Processed")))), /must be signed by the broker/);
});
test("rejects the estate as a checkpoint signer, and a terminal lot", async () => {
  await assert.rejects(buildAdvanceTx({ ...paramsFor("factory", lotUtxo(datumAt("Harvested"))), role: "estate" as any }), /cannot sign a checkpoint/);
  await assert.rejects(buildAdvanceTx(paramsFor("exporter", lotUtxo(datumAt("Exported")))), /final stage/);
});
test("rejects Sold without a sale, and a sale anywhere else", async () => {
  await assert.rejects(buildAdvanceTx(paramsFor("auctioneer", lotUtxo(datumAt("Brokered")))), /needs a sale/);
  await assert.rejects(buildAdvanceTx(paramsFor("factory", lotUtxo(datumAt("Harvested")), { note: "", sale: SALE })), /only be recorded at the Sold/);
});
test("rejects a lot UTxO that is not a valid passport", async () => {
  const good = lotUtxo(datumAt("Harvested"));
  const wrongAddr = known({ ...good, output: { ...good.output, address: factory.addr } });
  await assert.rejects(buildAdvanceTx(paramsFor("factory", wrongAddr)), /not at the LotTracker script address/);
  const noDatum = known({ ...good, input: { ...good.input, outputIndex: 5 }, output: { ...good.output, plutusData: undefined } });
  await assert.rejects(buildAdvanceTx(paramsFor("factory", noDatum)), /no inline datum/);
  const twoNfts = known({ ...good, input: { ...good.input, outputIndex: 6 }, output: { ...good.output, amount: [...good.output.amount, { unit: script.policyId + OTHER_LOT_NAME, quantity: "1" }] } });
  await assert.rejects(buildAdvanceTx(paramsFor("factory", twoNfts)), /exactly one lot NFT/);
  const wrongName = known({ ...good, input: { ...good.input, outputIndex: 7 }, output: { ...good.output, amount: [good.output.amount[0], { unit: script.policyId + OTHER_LOT_NAME, quantity: "1" }] } });
  await assert.rejects(buildAdvanceTx(paramsFor("factory", wrongName)), /lot_name does not match/);
  const foreignPolicy = known({ ...good, input: { ...good.input, outputIndex: 8 }, output: { ...good.output, amount: [good.output.amount[0], { unit: "ee".repeat(28) + LOT_NAME, quantity: "1" }] } });
  await assert.rejects(buildAdvanceTx(paramsFor("factory", foreignPolicy)), /exactly one lot NFT of policy/);
});
test("rejects bad collateral and bad spendable UTxOs", async () => {
  const lot = lotUtxo(datumAt("Harvested"));
  const p = paramsFor("factory", lot);
  const tok = [{ unit: "ab".repeat(28) + "01", quantity: "1" }];
  await assert.rejects(buildAdvanceTx({ ...p, collateral: wallet(stranger.addr, ada(5), "bb") }), /does not belong/);
  await assert.rejects(buildAdvanceTx({ ...p, collateral: wallet(factory.addr, ada(5), "bb", 0, tok) }), /carries tokens/);
  await assert.rejects(buildAdvanceTx({ ...p, collateral: wallet(factory.addr, ada(2), "bb") }), /need at least/);
  await assert.rejects(buildAdvanceTx({ ...p, collateral: wallet(factory.addr, ada(500), "bb") }), /cardano:prepare/);
  await assert.rejects(buildAdvanceTx({ ...p, spendable: [p.collateral] }), /must not include the collateral/);
  await assert.rejects(buildAdvanceTx({ ...p, spendable: [wallet(stranger.addr, ada(50), "ee")] }), /not at the factory wallet/);
  await assert.rejects(buildAdvanceTx({ ...p, spendable: [] }), /no pure-ADA UTxO/);
  await assert.rejects(buildAdvanceTx({ ...p, rolePkh: broker.pkh }), /./); // key does not match the datum rules / signer
});

// ---- negative: the REAL validator refuses tampered checkpoints ---------------------------------

/** The promise must fail because the VALIDATOR refused, not because the harness is broken. */
async function assertRefusedByValidator(p: Promise<unknown>) {
  await assert.rejects(p, (e: Error) => {
    if (process.env.SHOW_REFUSALS) console.log(`REFUSAL> ${e.message.replace(/\s+/g, " ").slice(0, 400)}`);
    // a genuine Plutus failure: the script ran and said no ("Error evaluated" = expect/fail, "Builtin error" = a failed pattern match)
    assert.match(e.message, /Tx evaluation failed: \{"message":"(Error evaluated|Builtin error)/);
    assert.doesNotMatch(e.message, /offline test tried to fetch|Unable to fetch|UTxO not found|Missing|not found|decode|deserial|Invalid address/i);
    return true;
  });
}

type Raw = {
  /** datum on the lot being spent (default Harvested) */
  from?: LotDatumFields;
  /** datum on the continuing output */
  to?: LotDatumFields;
  signer?: W;
  /** where the continuing output goes (default: the script) */
  outAddress?: string;
  /** hold the NFT in the continuing output (default true) */
  keepNft?: boolean;
  /** skip the continuing output entirely */
  noOutput?: boolean;
  /** two continuing outputs at the script */
  twoOutputs?: boolean;
  /** also spend a second lot at the script in the same tx */
  secondLot?: boolean;
  noDatum?: boolean;
  /** pay the wallet a second output holding the NFT (NFT copy attempt is impossible; this moves it) */
  nftToWallet?: boolean;
};

async function rawAdvance(o: Raw): Promise<string> {
  const from = o.from ?? datumAt("Harvested");
  const to = o.to ?? nextDatum(from, ({ Harvested: factory, Processed: broker, Brokered: auctioneer, Sold: exporter, Exported: exporter }[from.stage]).pkh, { note: "", sale: from.stage === "Brokered" ? SALE : undefined });
  const signer = o.signer ?? ({ Harvested: factory, Processed: broker, Brokered: auctioneer, Sold: exporter, Exported: exporter }[from.stage]);
  const lot = lotUtxo(from, "31");
  const unit = script.policyId + from.lotName;
  const b = new MeshTxBuilder({ evaluator });
  b.setCostModels(COST_MODELS);
  const spend = (u: UTxO) =>
    b.spendingPlutusScriptV3().txIn(u.input.txHash, u.input.outputIndex, u.output.amount, u.output.address, 0)
      .txInInlineDatumPresent().txInRedeemerValue(dataToCbor(advanceRedeemer()), "CBOR").txInScript(script.appliedCode);
  spend(lot);
  let second: UTxO | undefined;
  if (o.secondLot) {
    second = lotUtxo(datumAt(from.stage, { lotName: OTHER_LOT_NAME }), "32");
    spend(second);
  }
  const out = (addr: string, name: string, d: LotDatumFields, withNft: boolean) => {
    b.txOut(addr, [...(withNft ? [{ unit: script.policyId + name, quantity: "1" }] : []), { unit: "lovelace", quantity: "4000000" }]);
    if (!o.noDatum) b.txOutInlineDatumValue(looseDatumCbor(d), "CBOR");
  };
  if (!o.noOutput) {
    out(o.outAddress ?? script.scriptAddress, from.lotName, to, o.keepNft !== false);
    if (o.twoOutputs) out(script.scriptAddress, from.lotName, to, false);
    if (o.secondLot) out(script.scriptAddress, OTHER_LOT_NAME, datumAt(from.stage === "Harvested" ? "Processed" : "Brokered", { lotName: OTHER_LOT_NAME }), true);
  }
  void unit;
  b.requiredSignerHash(signer.pkh)
    .txInCollateral(wallet(signer.addr, ada(5), "bb", 0).input.txHash, 0, [{ unit: "lovelace", quantity: ada(5) }], signer.addr)
    .changeAddress(signer.addr)
    .selectUtxosFrom([wallet(signer.addr, ada(50), "cc", 1)]);
  return b.complete();
}

test("control: the hand-built Harvested -> Processed checkpoint is accepted (so the negatives mean something)", async () => {
  await assert.doesNotReject(rawAdvance({}));
});
test("control: hand-built checkpoints for every other stage are accepted too", async () => {
  await assert.doesNotReject(rawAdvance({ from: datumAt("Processed") }));
  await assert.doesNotReject(rawAdvance({ from: datumAt("Brokered") }));
  await assert.doesNotReject(rawAdvance({ from: datumAt("Sold") }));
});

const refused: Array<[string, () => Raw]> = [
  // wrong role
  ["wrong role signs and holds (broker takes the factory step)", () => ({ to: datumAt("Processed", { holder: broker.pkh }), signer: broker })],
  ["datum names the factory but the broker signs", () => ({ to: datumAt("Processed"), signer: broker })],
  ["a stranger signs and holds", () => ({ to: datumAt("Processed", { holder: stranger.pkh }), signer: stranger })],
  ["the estate signs the factory step", () => ({ to: datumAt("Processed", { holder: estate.pkh }), signer: estate })],
  ["auctioneer signs the exporter step", () => ({ from: datumAt("Sold"), to: datumAt("Exported", { holder: auctioneer.pkh }), signer: auctioneer })],
  // stage order
  ["skipped stage (Harvested -> Brokered)", () => ({ to: datumAt("Brokered"), signer: broker })],
  ["skipped stage (Processed -> Sold)", () => ({ from: datumAt("Processed"), to: datumAt("Sold"), signer: auctioneer })],
  ["no movement (Harvested -> Harvested)", () => ({ to: datumAt("Harvested", { holder: factory.pkh }), signer: factory })],
  ["going backwards (Brokered -> Processed)", () => ({ from: datumAt("Brokered"), to: datumAt("Processed"), signer: factory })],
  ["going backwards (Sold -> Brokered)", () => ({ from: datumAt("Sold"), to: datumAt("Brokered"), signer: broker })],
  // origin fields
  ["editing the region", () => ({ to: datumAt("Processed", { region: "Dimbula" }), signer: factory })],
  ["editing the grade", () => ({ to: datumAt("Processed", { grade: "OP" }), signer: factory })],
  ["changing the weight", () => ({ to: datumAt("Processed", { weightKg: 1199 }), signer: factory })],
  ["editing the harvest date", () => ({ to: datumAt("Processed", { harvestDate: Date.UTC(2026, 0, 1) }), signer: factory })],
  ["swapping the estate", () => ({ to: datumAt("Processed", { estate: factory.pkh }), signer: factory })],
  ["renaming the lot in the datum", () => ({ to: datumAt("Processed", { lotName: OTHER_LOT_NAME }), signer: factory })],
  // sale
  ["Sold with no sale", () => ({ from: datumAt("Brokered"), to: datumAt("Sold", { sale: null }), signer: auctioneer })],
  ["Sold with a zero price", () => ({ from: datumAt("Brokered"), to: datumAt("Sold", { sale: { ...SALE, priceLkr: 0 } }), signer: auctioneer })],
  ["Sold with a negative price", () => ({ from: datumAt("Brokered"), to: datumAt("Sold", { sale: { ...SALE, priceLkr: -5 } }), signer: auctioneer })],
  ["sneaking a sale in before Sold", () => ({ to: datumAt("Processed", { sale: SALE }), signer: factory })],
  ["rewriting the sale at Exported", () => ({ from: datumAt("Sold"), to: datumAt("Exported", { sale: { ...SALE, priceLkr: 1 } }), signer: exporter })],
  ["erasing the sale at Exported", () => ({ from: datumAt("Sold"), to: datumAt("Exported", { sale: null }), signer: exporter })],
  // terminal
  ["Exported is terminal (cannot be re-exported)", () => ({ from: datumAt("Exported"), to: datumAt("Exported"), signer: exporter })],
  ["Exported is terminal (cannot move on to anything)", () => ({ from: datumAt("Exported"), to: datumAt("Harvested", { holder: estate.pkh }), signer: estate })],
  // output shape
  ["dropping the NFT from the continuing output", () => ({ keepNft: false })],
  ["NFT moved to the wallet instead of the script", () => ({ outAddress: factory.addr })],
  ["continuing output at a different script address", () => ({ outAddress: otherScript.scriptAddress })],
  ["no continuing output at all", () => ({ noOutput: true })],
  ["two continuing outputs at the script", () => ({ twoOutputs: true })],
  ["continuing output without an inline datum", () => ({ noDatum: true })],
  // double satisfaction
  ["two script inputs in one transaction", () => ({ secondLot: true })],
];

for (const [label, opts] of refused) {
  test(`validator refuses: ${label}`, async () => {
    await assertRefusedByValidator(rawAdvance(opts()));
  });
}

// ---- defence in depth on the serialised transaction -------------------------------------------

test("assertAdvanceTxSafe rejects a tx that does not match the expectation", async () => {
  const p = paramsFor("factory", lotUtxo(datumAt("Harvested")));
  const b = await buildAdvanceTx(p);
  assert.doesNotThrow(() => assertAdvanceTxSafe(b, p));
  assert.throws(() => assertAdvanceTxSafe({ ...b, datumCbor: lotDatumCbor({ ...b.datum, weightKg: 7 }) }, p), /datum differs/);
  assert.throws(() => assertAdvanceTxSafe(b, { ...p, scriptAddress: otherScript.scriptAddress }), /exactly 1 output at the LotTracker script/);
  assert.throws(() => assertAdvanceTxSafe({ ...b, assetUnit: b.assetUnit.slice(0, -2) + "00" }, p), /exactly the one lot NFT|not the lot's NFT/);
  assert.throws(() => assertAdvanceTxSafe({ ...b, lockedLovelace: b.lockedLovelace + 1n }, p), /unexpected ADA/);
  assert.throws(() => assertAdvanceTxSafe({ ...b, ttlSlot: b.ttlSlot + 1 }, p), /TTL/);
  assert.throws(() => assertAdvanceTxSafe(b, { ...p, rolePkh: broker.pkh }), /required signers|holder/);
  assert.throws(() => assertAdvanceTxSafe({ ...b, collateral: { txHash: "11".repeat(32), outputIndex: 0 } }, p), /collateral/);
  assert.throws(() => assertAdvanceTxSafe(b, { ...p, lot: lotUtxo(datumAt("Harvested"), "88") }), /not spent exactly once/);
  assert.throws(() => assertAdvanceTxSafe(b, { ...p, spendable: [] }), /unexpected input/);
  assert.throws(() => assertAdvanceTxSafe(b, { ...p, roleAddress: stranger.addr }), /extra output|not at the signing role/);
});
