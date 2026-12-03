// Schema v2 builders, evaluated OFFLINE by the REAL compiled v2 validator (plutus.v2.json, via Scalus), with
// throwaway wallets. Three things are proven here:
//   1. the mint and every checkpoint the builders produce is accepted by the real validator, and the serialised
//      transaction is exactly what was intended (fees and transaction sizes are measured, not assumed);
//   2. the builders refuse bad input in words BEFORE a wallet is asked to sign;
//   3. DIFFERENTIAL: on hundreds of mutated datums, the TypeScript rule mirror (v2/rules.ts) agrees with the
//      real validator, accepted for accepted and refused for refused. A check that cannot disagree proves nothing,
//      so the mutations are generated field by field from the datum itself.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  MeshTxBuilder, MeshWallet, deserializeAddress, resolveSlotNo, resolveTxHash, type IEvaluator, type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus, deserializeTx } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, type Blueprint, type DerivedScript, type Registry } from "../../src/lib/cardano/script";
import { advanceRedeemer, dataToCbor } from "../../src/lib/cardano/codecs";
import { ADVANCE_LIMITS, type CheckpointRole } from "../../src/lib/cardano/advanceTx";
import { MINT_LIMITS, estimateLockedLovelace } from "../../src/lib/cardano/mintTx";
import { decodeLotDatumV2, lotDatumV2Cbor, sameDatumV2 } from "../../src/lib/cardano/v2/codecs";
import { MINT_V2_ALLOWANCE_LOVELACE, assertMintTxSafeV2, buildMintTxV2, type MintParamsV2 } from "../../src/lib/cardano/v2/mintTx";
import { assertAdvanceTxSafeV2, buildAdvanceTxV2, nextDatumV2, readLotUtxoV2, type AdvanceInputV2, type AdvanceParamsV2, type BuiltAdvanceV2 } from "../../src/lib/cardano/v2/advanceTx";
import { checkpointProblems, mintProblems, transitionProblems } from "../../src/lib/cardano/v2/rules";
import { buildEnvelope, checkpointDigest, groupOf, verifyCheckpointPayload, type OutRef } from "../../src/lib/cardano/v2/envelope";
import { MemoryPayloadStore } from "../../src/lib/cardano/v2/payloadStore";
import { lotNameFromSeed } from "../../src/lib/cardano/lotName";
import { STAGES } from "../../src/lib/types";
import type { LotDatumV2 } from "../../src/lib/cardano/v2/types";
import { bulkExported, DIGEST, exported as fxExported, harvested as fxHarvested, brokered as fxBrokered, processed as fxProcessed, sold as fxSold, midnightSold } from "./v2Fixtures";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.v2.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const noFetch: any = { fetchUTxOs: async () => { throw new Error("offline test tried to fetch from chain"); } };
const scalus = new OfflineEvaluatorScalus(noFetch, "preprod", undefined, COST_MODELS);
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
let counter = 0;
const wallet = (address: string, lovelace: string): UTxO => {
  counter++;
  return known({ input: { txHash: counter.toString(16).padStart(2, "0").repeat(32).slice(0, 64), outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: lovelace }] } });
};

let estate: W, factory: W, broker: W, auctioneer: W, exporter: W, stranger: W;
let script: DerivedScript;
let registry: Registry;
const roles = () => ({ factory, broker, auctioneer, exporter } as Record<CheckpointRole, W>);
const NOW = Date.UTC(2026, 10, 26);

before(async () => {
  [estate, factory, broker, auctioneer, exporter, stranger] = await Promise.all([mk(), mk(), mk(), mk(), mk(), mk()]);
  registry = { estate: [estate.pkh], factory: [factory.pkh], broker: [broker.pkh], auctioneer: [auctioneer.pkh], exporter: [exporter.pkh] };
  script = deriveScript(lotTrackerCode(bp), registry);
});

/** The fixture lot at each stage, with the REAL wallets' key hashes instead of the fixtures' fake keys. */
const holderOf = () => ({ Harvested: estate, Processed: factory, Brokered: broker, Sold: auctioneer, Exported: exporter });
const real = (d: LotDatumV2): LotDatumV2 => ({ ...d, estate: estate.pkh, holder: holderOf()[d.stage].pkh });
const harvested = () => real(fxHarvested());
const processed = () => real(fxProcessed());
const brokered = () => real(fxBrokered());
const sold = () => real(fxSold());
const exportedDatum = () => real(fxExported());

const lotUtxo = (d: LotDatumV2, lovelace = ada(10)): UTxO => {
  counter++;
  return known({
    input: { txHash: (counter + 200).toString(16).padStart(2, "0").repeat(32).slice(0, 64), outputIndex: 0 },
    output: {
      address: script.scriptAddress,
      amount: [{ unit: "lovelace", quantity: lovelace }, { unit: script.policyId + d.lotName, quantity: "1" }],
      plutusData: lotDatumV2Cbor(d, { unchecked: true }),
    },
  });
};

const arr = (x: any): any[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values()));

function advanceParams(role: CheckpointRole, lot: UTxO, advance: AdvanceInputV2): AdvanceParamsV2 {
  const r = roles()[role];
  return {
    appliedCode: script.appliedCode, policyId: script.policyId, scriptAddress: script.scriptAddress, registry,
    role, roleAddress: r.addr, rolePkh: r.pkh, lot, collateral: wallet(r.addr, ada(5)), spendable: [wallet(r.addr, ada(50))],
    advance, evaluator, costModels: COST_MODELS, nowMs: NOW,
  };
}

const groupInput = (to: LotDatumV2): AdvanceInputV2 => {
  const digest = to.checkpointDigests[to.checkpointDigests.length - 1];
  if (to.stage === "Processed") return { processing: to.processing!, digest };
  if (to.stage === "Brokered") return { brokerage: to.brokerage!, digest };
  if (to.stage === "Sold") return { sale: to.sale!, digest };
  return { export: to.export!, digest };
};

function mintParams(over: Partial<MintParamsV2> = {}): MintParamsV2 {
  const h = harvested();
  return {
    appliedCode: script.appliedCode, policyId: script.policyId, scriptAddress: script.scriptAddress, registry,
    estateAddress: estate.addr, estatePkh: estate.pkh,
    seed: wallet(estate.addr, ada(9934)), collateral: wallet(estate.addr, ada(5)), spendable: [wallet(estate.addr, ada(50))],
    lot: { lotId: h.lotId, origin: h.origin, digest: DIGEST(1) },
    evaluator, costModels: COST_MODELS, nowMs: NOW, ...over,
  };
}

function continuingUtxo(b: BuiltAdvanceV2): UTxO {
  const outs = arr((deserializeTx(b.unsignedTx).body() as any).outputs());
  const i = outs.findIndex((o) => o.address().toBech32() === script.scriptAddress);
  return known({
    input: { txHash: b.txHash, outputIndex: i },
    output: { address: script.scriptAddress, amount: [{ unit: "lovelace", quantity: String(outs[i].amount().coin()) }, { unit: b.assetUnit, quantity: "1" }], plutusData: outs[i].datum().asInlineData().toCbor() },
  });
}

// ====================================================================== 1. accepted by the real validator

const measured: { what: string; bytes: number; fee: bigint; locked: bigint }[] = [];

test("mint: the real v2 validator accepts it and the serialised transaction is exactly what was intended", async () => {
  const p = mintParams();
  const b = await buildMintTxV2(p);
  assert.equal(b.datum.stage, "Harvested");
  assert.equal(b.datum.holder, estate.pkh);
  assert.equal(b.datum.checkpointDigests.length, 1);
  assert.equal(b.assetUnit, script.policyId + b.lotName);
  assert.ok(b.fee > 150_000n && b.fee < MINT_LIMITS.maxFeeLovelace, `fee ${b.fee}`);
  assert.equal(b.lockedLovelace, estimateLockedLovelace(b.datumCbor));
  // read it back from the serialised bytes
  const body: any = deserializeTx(b.unsignedTx).body();
  const nft = arr(body.outputs()).find((o) => o.address().toBech32() === script.scriptAddress);
  assert.ok(sameDatumV2(decodeLotDatumV2(nft.datum().asInlineData().toCbor()), b.datum));
  assert.deepEqual(arr(body.requiredSigners()).map((h: any) => String(h.toCore())), [estate.pkh]);
  assert.equal(arr(body.collateral()).length, 1);
  measured.push({ what: "mint (Harvested)", bytes: b.unsignedTx.length / 2, fee: b.fee, locked: b.lockedLovelace });
  // the wallet can sign it without changing the transaction id
  const signed = await estate.w.signTx(b.unsignedTx, true);
  assert.equal(resolveTxHash(signed), b.txHash);
});

test("mint then all four checkpoints in order: each accepted by the real validator, sizes and fees measured", async () => {
  const mintP = mintParams();
  const m = await buildMintTxV2(mintP);
  const target = { ...harvested(), lotName: m.lotName };
  // the chain after the mint: the NFT UTxO the mint created
  const mintOuts = arr((deserializeTx(m.unsignedTx).body() as any).outputs());
  const mi = mintOuts.findIndex((o) => o.address().toBech32() === script.scriptAddress);
  let lot: UTxO = known({
    input: { txHash: m.txHash, outputIndex: mi },
    output: { address: script.scriptAddress, amount: [{ unit: "lovelace", quantity: String(mintOuts[mi].amount().coin()) }, { unit: m.assetUnit, quantity: "1" }], plutusData: mintOuts[mi].datum().asInlineData().toCbor() },
  });
  const steps: [CheckpointRole, LotDatumV2][] = [
    ["factory", { ...processed(), lotName: m.lotName }],
    ["broker", { ...brokered(), lotName: m.lotName }],
    ["auctioneer", { ...sold(), lotName: m.lotName }],
    ["exporter", { ...exportedDatum(), lotName: m.lotName }],
  ];
  let prev = target;
  for (const [role, want] of steps) {
    const b = await buildAdvanceTxV2(advanceParams(role, lot, groupInput(want)));
    assert.equal(b.toStage, want.stage);
    assert.equal(b.role, role);
    assert.ok(sameDatumV2(b.datum, want), `${want.stage}: built datum is not the intended one`);
    assert.ok(b.fee > 150_000n && b.fee < ADVANCE_LIMITS.maxFeeLovelace, `fee ${b.fee}`);
    assert.ok(b.lockedLovelace >= BigInt(lot.output.amount[0].quantity), "the locked ADA never shrinks");
    // everything earlier is carried unchanged and exactly one digest was added
    assert.deepEqual(b.datum.origin, prev.origin);
    assert.equal(b.datum.checkpointDigests.length, prev.checkpointDigests.length + 1);
    measured.push({ what: `checkpoint -> ${want.stage}`, bytes: b.unsignedTx.length / 2, fee: b.fee, locked: b.lockedLovelace });
    lot = continuingUtxo(b);
    prev = b.datum;
  }
  const final = readLotUtxoV2(lot, script.policyId, script.scriptAddress);
  assert.equal(final.datum.stage, "Exported");
  assert.equal(final.datum.checkpointDigests.length, 5);
  assert.ok(sameDatumV2(final.datum, { ...exportedDatum(), lotName: m.lotName }));
});

test("transaction sizes and fees stay far inside the Preprod limits (16 KiB, and the 1 ADA fee guard)", () => {
  assert.ok(measured.length >= 5, "the journey test ran first");
  for (const m of measured) {
    assert.ok(m.bytes < 16_384, `${m.what}: ${m.bytes} bytes`);
    assert.ok(m.fee < 1_000_000n, `${m.what}: fee ${m.fee}`);
  }
  console.log("v2 measured (unsigned tx bytes, fee lovelace, locked lovelace):");
  for (const m of measured) console.log(`  ${m.what.padEnd(26)} ${String(m.bytes).padStart(6)} B  fee ${m.fee}  locked ${m.locked}`);
});

test("a Midnight sale and a bulk export are accepted by the real validator too", async () => {
  const lotM = lotUtxo(brokered());
  const soldM = real(midnightSold());
  const b1 = await buildAdvanceTxV2(advanceParams("auctioneer", lotM, groupInput(soldM)));
  assert.equal(b1.datum.sale!.source, "midnight");
  const expB = { ...real(bulkExported()) };
  const b2 = await buildAdvanceTxV2(advanceParams("exporter", lotUtxo(soldM), groupInput(expB)));
  assert.equal(b2.datum.export!.packagingType, "Bulk");
});

test("the role wallet signs a checkpoint and signing does not change the transaction id", async () => {
  const b = await buildAdvanceTxV2(advanceParams("factory", lotUtxo(harvested()), groupInput(processed())));
  const signed = await factory.w.signTx(b.unsignedTx, true);
  assert.equal(resolveTxHash(signed), b.txHash);
});

// ====================================================================== 2. refused in words, before signing

const rejects = async (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: unknown) => re.test((e as Error).message), String(re));
const withProc = (f: (p: NonNullable<LotDatumV2["processing"]>) => object) => () => ({ ...processed(), processing: { ...processed().processing!, ...f(processed().processing!) } });

test("mint refusals (before anything is built)", async () => {
  await rejects(buildMintTxV2(mintParams({ registry: { ...registry, estate: [stranger.pkh] } })), /not in the registry/);
  await rejects(buildMintTxV2(mintParams({ lot: { ...mintParams().lot, origin: { ...harvested().origin, greenLeafWeightG: 0n } } })), /greenLeafWeightG/);
  await rejects(buildMintTxV2(mintParams({ lot: { ...mintParams().lot, lotId: "" } })), /lotId/);
  await rejects(buildMintTxV2(mintParams({ lot: { ...mintParams().lot, digest: "0102" } })), /exactly one 32-byte digest/);
  await rejects(buildMintTxV2(mintParams({ lot: { ...mintParams().lot, origin: { ...harvested().origin, estateName: "x".repeat(97) } } })), /estateName/);
  // the spec's stricter checks (not in the contract) still stop a non-NFC name
  await rejects(buildMintTxV2(mintParams({ lot: { ...mintParams().lot, origin: { ...harvested().origin, estateName: "Café" } } })), /NFC/);
  // wallet shape
  await rejects(buildMintTxV2(mintParams({ seed: wallet(estate.addr, ada(5)) })), /needs at least/);
  const p = mintParams();
  await rejects(buildMintTxV2({ ...p, collateral: p.seed }), /different UTxOs/);
  await rejects(buildMintTxV2({ ...p, collateral: wallet(estate.addr, ada(50)) }), /keep it at most/);
  await rejects(buildMintTxV2({ ...p, collateral: wallet(estate.addr, ada(1)) }), /need at least/);
  await rejects(buildMintTxV2({ ...p, seed: wallet(stranger.addr, ada(50)) }), /does not belong to the estate/);
  await rejects(buildMintTxV2({ ...p, estatePkh: "zz" }), /refusing to build|56 lowercase/);
});

test("the seed must also cover the ADA the bigger v2 datum locks, plus an allowance", async () => {
  const b = await buildMintTxV2(mintParams());
  const need = b.lockedLovelace + MINT_V2_ALLOWANCE_LOVELACE;
  assert.ok(need > 0n);
  // just below what is needed is refused (when that exceeds the v1 floor of 10 ADA); the normal seed is far above it
  const floor = need > MINT_LIMITS.minSeedLovelace ? need : MINT_LIMITS.minSeedLovelace;
  await rejects(buildMintTxV2(mintParams({ seed: wallet(estate.addr, String(floor - 1n)) })), /needs at least/);
});

test("checkpoint refusals: wrong role, wrong input shape, the final stage", async () => {
  const lot = lotUtxo(harvested());
  await rejects(buildAdvanceTxV2(advanceParams("broker", lot, groupInput(processed()))), /must be signed by the factory, not the broker/);
  await rejects(buildAdvanceTxV2(advanceParams("exporter", lot, groupInput(processed()))), /must be signed by the factory/);
  // wrong group for the stage
  await rejects(buildAdvanceTxV2(advanceParams("factory", lot, { brokerage: brokered().brokerage!, digest: DIGEST(2) })), /takes exactly the processing group/);
  await rejects(buildAdvanceTxV2(advanceParams("factory", lot, { processing: processed().processing!, sale: sold().sale!, digest: DIGEST(2) } as unknown as AdvanceInputV2)), /takes exactly the processing group/);
  // nothing follows Exported
  await rejects(buildAdvanceTxV2(advanceParams("exporter", lotUtxo(exportedDatum()), groupInput(processed()))), /final stage/);
  // a lot UTxO that is not a v2 passport
  const bad = known({ input: { txHash: "ee".repeat(32), outputIndex: 0 }, output: { address: script.scriptAddress, amount: [{ unit: "lovelace", quantity: ada(10) }, { unit: script.policyId + "ab".repeat(32), quantity: "1" }], plutusData: "d87980" } });
  await rejects(buildAdvanceTxV2(advanceParams("factory", bad, groupInput(processed()))), /12 fields/);
});

test("checkpoint refusals carry the contract's reasons, stage by stage", async () => {
  const cases: [string, CheckpointRole, LotDatumV2, LotDatumV2, RegExp][] = [
    ["factory receives a different weight", "factory", harvested(), withProc(() => ({ receivedGreenLeafWeightG: 499_999n }))(), /exactly the weight the estate declared/],
    ["made tea above accepted leaf", "factory", harvested(), withProc(() => ({ rejectedLeafWeightG: 100_000n, madeTeaWeightG: 400_001n, dispatchNetWeightG: 400_001n }))(), /cannot exceed the accepted green leaf/],
    ["empty grade", "factory", harvested(), withProc(() => ({ teaGrade: "" }))(), /teaGrade/],
    ["broker receives less than was dispatched", "broker", processed(), { ...brokered(), brokerage: { ...brokered().brokerage!, receivedWeightG: 109_000n, auctionQuantityG: 109_000n } }, /exactly the weight that was dispatched/],
    ["sample ignored", "broker", processed(), { ...brokered(), brokerage: { ...brokered().brokerage!, sampleWeightG: 1_000n } }, /auction quantity must be the received weight minus the sample/],
    ["wrong sale total", "auctioneer", brokered(), { ...sold(), sale: { ...sold().sale!, totalSaleMinor: 13_750_001n } }, /sale total/],
    ["only part of the lot sold", "auctioneer", brokered(), { ...sold(), sale: { ...sold().sale!, soldQuantityG: 100_000n, totalSaleMinor: 12_500_000n } }, /whole listed lot/],
    ["manual sale with a Midnight id", "auctioneer", brokered(), { ...sold(), sale: { ...sold().sale!, midnightAuctionId: "MN-1" } }, /demo-manual sale must not carry Midnight/],
    ["export differs from what was sold", "exporter", sold(), { ...exportedDatum(), export: { ...exportedDatum().export!, receivedWeightG: 109_000n, exportedWeightG: 109_000n } }, /exactly what was sold/],
    ["short commitment", "exporter", sold(), { ...exportedDatum(), export: { ...exportedDatum().export!, cusdecCommitment: "c3c3" } }, /customs-declaration commitment/],
  ];
  for (const [what, role, old, next, re] of cases) {
    await rejects(buildAdvanceTxV2(advanceParams(role, lotUtxo(old), groupInput(next))), re).catch((e) => { throw new Error(`${what}: ${(e as Error).message}`); });
  }
});

// ====================================================================== safety re-read of the serialised tx

test("the safety check refuses a transaction that is not exactly the intended checkpoint", async () => {
  const lot = lotUtxo(harvested());
  const p = advanceParams("factory", lot, groupInput(processed()));
  const b = await buildAdvanceTxV2(p);
  assert.doesNotThrow(() => assertAdvanceTxSafeV2(b, p));
  const safe = (bb: BuiltAdvanceV2, pp: typeof p) => assert.throws(() => assertAdvanceTxSafeV2(bb, pp), /refusing to use the built transaction/);
  safe({ ...b, datumCbor: lotDatumV2Cbor({ ...b.datum, lotId: "OTHER-LOT" }) }, p);
  safe({ ...b, ttlSlot: b.ttlSlot + 1 }, p);
  safe({ ...b, lockedLovelace: b.lockedLovelace + 1n }, p);
  safe({ ...b, assetUnit: script.policyId + "cd".repeat(32) }, p);
  safe(b, { ...p, rolePkh: broker.pkh });
  safe(b, { ...p, spendable: [] });
  safe(b, { ...p, scriptAddress: deriveScript(lotTrackerCode(bp), { ...registry, exporter: [stranger.pkh] }).scriptAddress });
  safe(b, { ...p, roleAddress: stranger.addr });
  // a datum that decodes but breaks a contract rule is refused even if it is the "intended" one
  const broken = { ...b.datum, processing: { ...b.datum.processing!, dispatchNetWeightG: 1n } };
  safe({ ...b, datum: broken, datumCbor: lotDatumV2Cbor(broken, { unchecked: true }) }, p);
});

test("the mint safety check refuses a transaction that is not exactly the intended mint", async () => {
  const p = mintParams();
  const b = await buildMintTxV2(p);
  assert.doesNotThrow(() => assertMintTxSafeV2(b, p));
  const safe = (bb: typeof b, pp: typeof p) => assert.throws(() => assertMintTxSafeV2(bb, pp), /refusing to use the built transaction/);
  safe({ ...b, datumCbor: lotDatumV2Cbor({ ...b.datum, lotId: "OTHER-LOT" }) }, p);
  safe({ ...b, ttlSlot: b.ttlSlot + 1 }, p);
  safe({ ...b, lockedLovelace: b.lockedLovelace + 1n }, p);
  safe(b, { ...p, estatePkh: factory.pkh });
  safe(b, { ...p, spendable: [] , seed: wallet(estate.addr, ada(9000)) });
  safe(b, { ...p, registry: { ...registry, estate: [stranger.pkh] } });
});

test("nextDatumV2 builds exactly the next datum: stage, holder, one group, one digest", () => {
  const n = nextDatumV2(harvested(), factory.pkh, groupInput(processed()));
  assert.ok(sameDatumV2(n, processed()));
  assert.deepEqual(checkpointProblems(registry, harvested(), n, [factory.pkh]), []);
  assert.throws(() => nextDatumV2(exportedDatum(), exporter.pkh, groupInput(processed())), /final stage/);
});

// ====================================================================== 3. differential: TS mirror vs the real validator

const looksLikeScriptRefusal = (e: unknown) => /Evaluate redeemers failed|ScriptFailures|EvaluationFailure|Tx evaluation failed/i.test(String((e as Error)?.message ?? e));

/** Asks the real validator about an arbitrary next datum, with a hand-built transaction and no builder guards. */
async function validatorAccepts(old: LotDatumV2, next: LotDatumV2, signer: W): Promise<boolean> {
  const lot = lotUtxo(old);
  const builder = new MeshTxBuilder({ evaluator });
  builder.setCostModels(COST_MODELS);
  const ttl = Number(resolveSlotNo("preprod", NOW + 2 * 3600 * 1000));
  builder
    .spendingPlutusScriptV3()
    .txIn(lot.input.txHash, lot.input.outputIndex, lot.output.amount, lot.output.address, 0)
    .txInInlineDatumPresent()
    .txInRedeemerValue(dataToCbor(advanceRedeemer()), "CBOR")
    .txInScript(script.appliedCode)
    .txOut(script.scriptAddress, [{ unit: script.policyId + old.lotName, quantity: "1" }, { unit: "lovelace", quantity: ada(10) }])
    .txOutInlineDatumValue(lotDatumV2Cbor(next, { unchecked: true }), "CBOR")
    .requiredSignerHash(signer.pkh)
    .txInCollateral(...(() => { const c = wallet(signer.addr, ada(5)); return [c.input.txHash, c.input.outputIndex, c.output.amount, c.output.address] as const; })())
    .invalidHereafter(ttl)
    .changeAddress(signer.addr)
    .selectUtxosFrom([wallet(signer.addr, ada(50))]);
  try { await builder.complete(); return true; } catch (e) { if (looksLikeScriptRefusal(e)) return false; throw e; }
}

type Case = { label: string; old: LotDatumV2; next: LotDatumV2; signer: W };

const BIG_FIELDS = new Set<string>();
/** Every way to nudge one field of one group: bigints by +1, -1, 0 and a huge value; text to empty, 97 bytes, and a one-byte change. */
function fieldCases(label: string, old: LotDatumV2, valid: LotDatumV2, signer: W, group: "origin" | "processing" | "brokerage" | "sale" | "export"): Case[] {
  const out: Case[] = [];
  const g = valid[group] as Record<string, unknown>;
  for (const [k, v] of Object.entries(g)) {
    if (k === "source" || k === "packagingType") continue; // enums: covered by explicit cases
    const variants: unknown[] = [];
    if (typeof v === "bigint") variants.push(v + 1n, v - 1n, 0n, 10n ** 16n, -v);
    else if (typeof v === "string" && k.endsWith("Commitment")) variants.push("", "c3c3", "c3".repeat(33)); // hex fields: only valid hex
    else if (typeof v === "string") variants.push("", "x".repeat(97), v + "x", v.slice(0, -1) || "y");
    for (const x of variants) {
      BIG_FIELDS.add(`${group}.${k}`);
      out.push({ label: `${label}: ${group}.${k} = ${typeof x === "bigint" ? x : JSON.stringify(String(x).slice(0, 12))}`, old, next: { ...valid, [group]: { ...g, [k]: x } } as LotDatumV2, signer });
    }
  }
  return out;
}

function stageCases(): Case[] {
  const cases: Case[] = [];
  const stages: [string, LotDatumV2, LotDatumV2, W, "processing" | "brokerage" | "sale" | "export"][] = [
    ["Processed", harvested(), processed(), factory, "processing"],
    ["Brokered", processed(), brokered(), broker, "brokerage"],
    ["Sold", brokered(), sold(), auctioneer, "sale"],
    ["Exported", sold(), exportedDatum(), exporter, "export"],
  ];
  for (const [name, old, valid, signer, group] of stages) {
    cases.push({ label: `${name}: control`, old, next: valid, signer });
    cases.push(...fieldCases(name, old, valid, signer, group));
    // who signs and who is recorded as the holder
    for (const [wname, w] of Object.entries({ estate, factory, broker, auctioneer, exporter, stranger })) {
      cases.push({ label: `${name}: ${wname} signs and is the holder`, old, next: { ...valid, holder: w.pkh }, signer: w });
      cases.push({ label: `${name}: the right role signs but ${wname} is recorded`, old, next: { ...valid, holder: w.pkh }, signer });
    }
    // header and digests
    cases.push({ label: `${name}: lot id changes`, old, next: { ...valid, lotId: "OTHER" }, signer });
    cases.push({ label: `${name}: estate changes`, old, next: { ...valid, estate: stranger.pkh }, signer });
    cases.push({ label: `${name}: schema version changes`, old, next: { ...valid, schemaVersion: 3 as unknown as 2 }, signer });
    cases.push({ label: `${name}: origin changes`, old, next: { ...valid, origin: { ...valid.origin, teaRegion: "Fake" } }, signer });
    cases.push({ label: `${name}: no digest added`, old, next: { ...valid, checkpointDigests: old.checkpointDigests }, signer });
    cases.push({ label: `${name}: two digests added`, old, next: { ...valid, checkpointDigests: [...valid.checkpointDigests, DIGEST(5)] }, signer });
    cases.push({ label: `${name}: earlier digest rewritten`, old, next: { ...valid, checkpointDigests: [DIGEST(5), ...valid.checkpointDigests.slice(1)] }, signer });
    cases.push({ label: `${name}: short digest`, old, next: { ...valid, checkpointDigests: [...old.checkpointDigests, "0102"] }, signer });
    // group presence and preservation
    cases.push({ label: `${name}: wrong stage`, old, next: { ...valid, stage: "Harvested" }, signer });
    cases.push({ label: `${name}: skips ahead`, old, next: { ...valid, stage: "Exported" }, signer });
    cases.push({ label: `${name}: group missing`, old, next: { ...valid, [group]: null } as LotDatumV2, signer });
    cases.push({ label: `${name}: export group too early`, old, next: { ...valid, export: exportedDatum().export } as LotDatumV2, signer });
    for (const earlier of ["processing", "brokerage", "sale"] as const) {
      if (valid[earlier] && earlier !== group) {
        cases.push({ label: `${name}: ${earlier} dropped`, old, next: { ...valid, [earlier]: null } as LotDatumV2, signer });
        cases.push({ label: `${name}: ${earlier} edited`, old, next: { ...valid, [earlier]: { ...valid[earlier]!, ...(earlier === "processing" ? { teaGrade: "OP" } : earlier === "brokerage" ? { brokerCode: "XYZ" } : { winnerId: "OTHER" }) } } as LotDatumV2, signer });
      }
    }
  }
  // sale source rules
  const b = brokered();
  const s = sold();
  cases.push({ label: "Sold: demo-manual with a Midnight auction id", old: b, next: { ...s, sale: { ...s.sale!, midnightAuctionId: "MN-1" } }, signer: auctioneer });
  cases.push({ label: "Sold: demo-manual with a result reference", old: b, next: { ...s, sale: { ...s.sale!, midnightResultRef: "R-1" } }, signer: auctioneer });
  cases.push({ label: "Sold: Midnight with both references", old: b, next: real(midnightSold()), signer: auctioneer });
  cases.push({ label: "Sold: Midnight with no references", old: b, next: { ...s, sale: { ...s.sale!, source: "midnight" } }, signer: auctioneer });
  cases.push({ label: "Sold: Midnight with one reference", old: b, next: { ...s, sale: { ...s.sale!, source: "midnight", midnightAuctionId: "MN-1" } }, signer: auctioneer });
  cases.push({ label: "Sold: Midnight with an empty reference", old: b, next: { ...s, sale: { ...s.sale!, source: "midnight", midnightAuctionId: "MN-1", midnightResultRef: "" } }, signer: auctioneer });
  cases.push({ label: "Exported: bulk packaging", old: real(midnightSold()), next: real(bulkExported()), signer: exporter });
  cases.push({ label: "Exported: the sale group differs from the old one", old: sold(), next: { ...exportedDatum(), sale: { ...sold().sale!, winnerId: "OTHER" } }, signer: exporter });
  return cases;
}

test("DIFFERENTIAL (checkpoints): the TypeScript rule mirror and the real validator agree on every mutated datum", async () => {
  const cases = stageCases();
  assert.ok(cases.length > 300, `only ${cases.length} cases`);
  let accepted = 0, refused = 0;
  const disagreements: string[] = [];
  for (const c of cases) {
    const problems = transitionProblems(registry, c.old, c.next, [c.signer.pkh]);
    const mirror = problems.length === 0;
    const real_ = await validatorAccepts(c.old, c.next, c.signer);
    if (real_) accepted++; else refused++;
    if (mirror !== real_) disagreements.push(`${c.label}: mirror ${mirror ? "accepts" : "refuses"} (${problems[0] ?? "-"}), validator ${real_ ? "accepts" : "refuses"}`);
  }
  console.log(`differential (checkpoints): ${cases.length} datums, validator accepted ${accepted}, refused ${refused}, disagreements ${disagreements.length}`);
  assert.deepEqual(disagreements, []);
  assert.ok(accepted >= 8 && refused >= 200, `both outcomes are well represented (accepted ${accepted}, refused ${refused})`);
});

/** One mint case: a fresh seed (its hash is the asset name), the datum built for that name, asked of BOTH the mirror and the validator. */
async function mintCase(make: (name: string) => LotDatumV2, signer: W): Promise<{ mirror: boolean; validator: boolean }> {
  const { lotNameFromSeed } = await import("../../src/lib/cardano/lotName");
  const { createLotRedeemer } = await import("../../src/lib/cardano/codecs");
  const seed = wallet(signer.addr, ada(9934));
  const name = lotNameFromSeed({ txHash: seed.input.txHash, outputIndex: seed.input.outputIndex });
  const d = make(name);
  const mirror = mintProblems(registry, d, name, [signer.pkh]).length === 0;
  const builder = new MeshTxBuilder({ evaluator });
  builder.setCostModels(COST_MODELS);
  const ttl = Number(resolveSlotNo("preprod", NOW + 2 * 3600 * 1000));
  const collateral = wallet(signer.addr, ada(5));
  builder
    .txIn(seed.input.txHash, seed.input.outputIndex, seed.output.amount, seed.output.address, 0)
    .mintPlutusScriptV3()
    .mint("1", script.policyId, name)
    .mintingScript(script.appliedCode)
    .mintRedeemerValue(dataToCbor(createLotRedeemer({ txHash: seed.input.txHash, outputIndex: seed.input.outputIndex })), "CBOR")
    .txOut(script.scriptAddress, [{ unit: script.policyId + name, quantity: "1" }, { unit: "lovelace", quantity: ada(10) }])
    .txOutInlineDatumValue(lotDatumV2Cbor(d, { unchecked: true }), "CBOR")
    .requiredSignerHash(signer.pkh)
    .txInCollateral(collateral.input.txHash, collateral.input.outputIndex, collateral.output.amount, collateral.output.address)
    .invalidHereafter(ttl)
    .changeAddress(signer.addr)
    .selectUtxosFrom([wallet(signer.addr, ada(50))]);
  try { await builder.complete(); return { mirror, validator: true }; } catch (e) { if (looksLikeScriptRefusal(e)) return { mirror, validator: false }; throw e; }
}

test("DIFFERENTIAL (mint): the TypeScript mirror and the real validator agree on mutated new lots", async () => {
  const base = harvested();
  const cases: { label: string; d: (name: string) => LotDatumV2; signer: W }[] = [{ label: "control", d: (n) => ({ ...base, lotName: n }), signer: estate }];
  for (const [k, v] of Object.entries(base.origin)) {
    const variants = typeof v === "bigint" ? [v + 1n, v - 1n, 0n, 10n ** 16n] : ["", "x".repeat(97), v + "x"];
    for (const x of variants) cases.push({ label: `origin.${k} = ${String(x).slice(0, 12)}`, d: (n) => ({ ...base, lotName: n, origin: { ...base.origin, [k]: x } }), signer: estate });
  }
  cases.push(
    { label: "lot id empty", d: (n) => ({ ...base, lotName: n, lotId: "" }), signer: estate },
    { label: "schema version 1", d: (n) => ({ ...base, lotName: n, schemaVersion: 1 as unknown as 2 }), signer: estate },
    { label: "wrong lot name", d: () => ({ ...base, lotName: "00" }), signer: estate },
    { label: "stage Processed", d: (n) => ({ ...base, lotName: n, stage: "Processed" }), signer: estate },
    { label: "holder is not the estate", d: (n) => ({ ...base, lotName: n, holder: factory.pkh }), signer: estate },
    { label: "a processing group at mint", d: (n) => ({ ...base, lotName: n, processing: processed().processing }), signer: estate },
    { label: "a sale at mint", d: (n) => ({ ...base, lotName: n, sale: sold().sale }), signer: estate },
    { label: "two digests", d: (n) => ({ ...base, lotName: n, checkpointDigests: [DIGEST(1), DIGEST(2)] }), signer: estate },
    { label: "no digest", d: (n) => ({ ...base, lotName: n, checkpointDigests: [] }), signer: estate },
    { label: "short digest", d: (n) => ({ ...base, lotName: n, checkpointDigests: ["0102"] }), signer: estate },
    { label: "a stranger mints in its own name", d: (n) => ({ ...base, lotName: n, estate: stranger.pkh, holder: stranger.pkh }), signer: stranger },
    { label: "the estate datum but a stranger signs", d: (n) => ({ ...base, lotName: n }), signer: stranger },
  );
  const disagreements: string[] = [];
  let accepted = 0, refused = 0;
  for (const c of cases) {
    const { mirror, validator } = await mintCase(c.d, c.signer);
    if (validator) accepted++; else refused++;
    if (mirror !== validator) disagreements.push(`${c.label}: mirror ${mirror ? "accepts" : "refuses"}, validator ${validator ? "accepts" : "refuses"}`);
  }
  console.log(`differential (mint): ${cases.length} datums, validator accepted ${accepted}, refused ${refused}, disagreements ${disagreements.length}`);
  assert.deepEqual(disagreements, []);
  assert.ok(accepted >= 1 && refused >= 20, `accepted ${accepted}, refused ${refused}`);
});

// ====================================================================== 4. digests end to end

test("digests end to end: mint and four checkpoints carry REAL envelope digests, and the stored payloads verify against what the chain recorded", async () => {
  const store = new MemoryPayloadStore();
  const seed = wallet(estate.addr, ada(9934));
  const seedRef: OutRef = { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex };
  const lotName = lotNameFromSeed(seedRef);
  const assetId = script.policyId + lotName;
  const eventAt = (k: number) => new Date(Date.UTC(2026, 10, 25 + k, 8, 30)).toISOString();
  const target: Record<string, LotDatumV2> = { Harvested: harvested(), Processed: processed(), Brokered: brokered(), Sold: sold(), Exported: exportedDatum() };

  // 1. the mint: the envelope names the seed, is stored BEFORE the transaction is built, and its digest goes in the datum
  const h = harvested();
  const mintEnv = buildEnvelope({ stage: "Harvested", assetId, lotId: h.lotId, signerKeyHash: estate.pkh, eventAt: eventAt(0), group: h.origin, seedOutRef: seedRef });
  const d0 = await store.put(mintEnv);
  assert.equal(d0, await checkpointDigest(mintEnv));
  const m = await buildMintTxV2(mintParams({ seed, lot: { lotId: h.lotId, origin: h.origin, digest: d0 } }));
  assert.equal(m.lotName, lotName);
  assert.deepEqual(m.datum.checkpointDigests, [d0]);
  const mintOuts = arr((deserializeTx(m.unsignedTx).body() as any).outputs());
  const mi = mintOuts.findIndex((o) => o.address().toBech32() === script.scriptAddress);
  let lot: UTxO = known({
    input: { txHash: m.txHash, outputIndex: mi },
    output: { address: script.scriptAddress, amount: [{ unit: "lovelace", quantity: String(mintOuts[mi].amount().coin()) }, { unit: m.assetUnit, quantity: "1" }], plutusData: mintOuts[mi].datum().asInlineData().toCbor() },
  });
  const datums: LotDatumV2[] = [decodeLotDatumV2(lot.output.plutusData!)];
  const spent: (OutRef | null)[] = [null];

  // 2. each checkpoint: envelope naming the output it will spend, stored first, digest into the builder
  const roleOf = ["factory", "broker", "auctioneer", "exporter"] as const;
  for (let k = 1; k < 5; k++) {
    const stage = STAGES[k];
    const want = { ...target[stage], lotName };
    const signer = roles()[roleOf[k - 1]];
    const prev: OutRef = { txHash: lot.input.txHash, outputIndex: lot.input.outputIndex };
    const env = buildEnvelope({ stage, assetId, lotId: h.lotId, signerKeyHash: signer.pkh, eventAt: eventAt(k), group: groupOf(want, stage)!, previousOutRef: prev });
    const digest = await store.put(env);
    const b = await buildAdvanceTxV2(advanceParams(roleOf[k - 1], lot, { ...groupInput(want), digest }));
    assert.equal(b.datum.checkpointDigests[k], digest);
    assert.equal(b.datum.checkpointDigests.length, k + 1);
    spent.push(prev);
    lot = continuingUtxo(b);
    datums.push(decodeLotDatumV2(lot.output.plutusData!));
  }

  // 3. read side: for every checkpoint, fetch the payload by the digest the CHAIN recorded and verify it
  for (let k = 0; k < 5; k++) {
    const recorded = datums[k].checkpointDigests[k];
    const env = await store.get(recorded);
    const r = await verifyCheckpointPayload({ envelope: env, checkpointIndex: k, datumAfter: datums[k], policyId: script.policyId, previousOutRef: spent[k], ...(k === 0 ? { seedOutRef: seedRef } : {}) });
    assert.deepEqual(r, { status: "verified", problems: [] }, STAGES[k]);
  }
  // 4. a payload nobody can open is reported as unavailable; a swapped payload as a mismatch
  assert.equal((await verifyCheckpointPayload({ envelope: null, checkpointIndex: 2, datumAfter: datums[2], policyId: script.policyId, previousOutRef: spent[2] })).status, "unavailable");
  const other = await store.get(datums[3].checkpointDigests[3]);
  assert.equal((await verifyCheckpointPayload({ envelope: other, checkpointIndex: 2, datumAfter: datums[2], policyId: script.policyId, previousOutRef: spent[2] })).status, "mismatch");
});
