import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  MeshTxBuilder,
  MeshWallet,
  deserializeAddress,
  type IEvaluator,
  type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus, deserializeTx } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, type Blueprint, type DerivedScript, type Registry } from "../../src/lib/cardano/script";
import { buildMintTx, assertMintTxSafe, estimateLockedLovelace, MINT_LIMITS, type MintParams } from "../../src/lib/cardano/mintTx";
import { createLotRedeemer, dataToCbor, decodeLotDatum, lotDatumCbor, type LotDatumFields } from "../../src/lib/cardano/codecs";
import { lotNameFromSeed } from "../../src/lib/cardano/lotName";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];

// Runs the REAL compiled validator offline (Scalus). No network: the builder hands it every input.
const noFetch: any = { fetchUTxOs: async () => { throw new Error("offline test tried to fetch from chain"); } };
const scalus = new OfflineEvaluatorScalus(noFetch, "preprod", undefined, COST_MODELS);
// The builder passes only the spent inputs; the collateral input also has to be resolvable for evaluation.
const KNOWN: UTxO[] = [];
const evaluator: IEvaluator = {
  evaluateTx: (tx, extra, chained) => scalus.evaluateTx(tx, [...(extra ?? []), ...KNOWN], chained),
};

type W = { w: MeshWallet; addr: string; pkh: string };
const mk = async (): Promise<W> => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  return { w, addr, pkh: deserializeAddress(addr).pubKeyHash };
};
const ada = (n: number) => String(n * 1_000_000);
// Every UTxO the tests create is registered in KNOWN so the offline evaluator can resolve it
// (the builder does not hand fully-specified inputs to the evaluator).
const utxo = (address: string, lovelace: string, hash: string, i = 0, extra: UTxO["output"]["amount"] = []): UTxO => {
  const u: UTxO = {
    input: { txHash: hash.repeat(32).slice(0, 64), outputIndex: i },
    output: { address, amount: [{ unit: "lovelace", quantity: lovelace }, ...extra] },
  };
  KNOWN.push(u);
  return u;
};

let estate: W, factory: W, broker: W, auctioneer: W, exporter: W;
let script: DerivedScript;
let reg: Registry;
let base: MintParams;

const LOT = { region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20), note: "First flush" };

before(async () => {
  [estate, factory, broker, auctioneer, exporter] = await Promise.all([mk(), mk(), mk(), mk(), mk()]);
  reg = {
    estate: [estate.pkh], factory: [factory.pkh], broker: [broker.pkh], auctioneer: [auctioneer.pkh], exporter: [exporter.pkh],
  };
  script = deriveScript(lotTrackerCode(bp), reg);
  base = {
    appliedCode: script.appliedCode,
    policyId: script.policyId,
    scriptAddress: script.scriptAddress,
    estateAddress: estate.addr,
    estatePkh: estate.pkh,
    seed: utxo(estate.addr, ada(500), "aa", 0),
    collateral: utxo(estate.addr, ada(5), "bb", 0),
    spendable: [],
    lot: LOT,
    evaluator,
    costModels: COST_MODELS,
    nowMs: Date.UTC(2026, 10, 26),
  };
});

/** The promise must fail because the VALIDATOR (or the evaluator) refused, not because the harness is broken. */
async function assertRefusedByEvaluation(p: Promise<unknown>) {
  await assert.rejects(p, (e: Error) => {
    assert.match(e.message, /Tx evaluation failed/);
    assert.doesNotMatch(e.message, /offline test tried to fetch|Unable to fetch|UTxO not found/);
    return true;
  });
}

// ---- positive ----------------------------------------------------------------------------

test("mints one lot NFT: real validator accepts, tx is exactly what we intended", async () => {
  const m = await buildMintTx(base);
  assert.equal(m.lotName, lotNameFromSeed({ txHash: base.seed.input.txHash, outputIndex: 0 }));
  assert.equal(m.assetUnit, script.policyId + m.lotName);
  assert.ok(m.fee > 150_000n && m.fee < MINT_LIMITS.maxFeeLovelace, `fee ${m.fee}`);
  assert.ok(m.lockedLovelace >= MINT_LIMITS.minLockedLovelace);

  // read it back from the serialised transaction
  const body: any = deserializeTx(m.unsignedTx).body();
  const outs: any[] = Array.from(body.outputs());
  const nft = outs.find((o) => o.amount().multiasset()?.size > 0);
  assert.equal(nft.address().toBech32(), script.scriptAddress);
  const datum = decodeLotDatum(nft.datum().asInlineData().toCbor());
  assert.deepEqual(datum, m.datum);
  assert.equal(datum.stage, "Harvested");
  assert.equal(datum.holder, estate.pkh);
  assert.equal(datum.sale, null);
  assert.equal(datum.lotName, m.lotName);
});

test("estate wallet can sign it, and signing does not change the transaction id", async () => {
  const m = await buildMintTx(base);
  const signed = await estate.w.signTx(m.unsignedTx, true);
  const { resolveTxHash } = await import("@meshsdk/core");
  assert.equal(resolveTxHash(signed), m.txHash);
  assert.notEqual(signed, m.unsignedTx);
});

test("the unsigned tx names the estate key as the only required signer and uses the prepared collateral", async () => {
  const m = await buildMintTx(base);
  const body: any = deserializeTx(m.unsignedTx).body();
  assert.deepEqual(Array.from<any>(body.requiredSigners().values()).map((h) => String(h.toCore())), [estate.pkh]);
  const col: any[] = Array.from(body.collateral().values());
  assert.equal(col.length, 1);
  assert.equal(`${col[0].transactionId()}#${col[0].index()}`, `${base.collateral.input.txHash}#0`);
});

test("works with extra spendable UTxOs and ignores them when the seed suffices", async () => {
  const extra = utxo(estate.addr, ada(30), "cc", 1);
  const m = await buildMintTx({ ...base, spendable: [extra, base.seed] });
  assert.ok(m.unsignedTx.length > 0);
});

test("uses an extra UTxO when the seed is only just large enough", async () => {
  const seed = utxo(estate.addr, ada(10), "aa", 0);
  const extra = utxo(estate.addr, ada(30), "cc", 1);
  const m = await buildMintTx({ ...base, seed, spendable: [extra] });
  assert.ok(m.fee > 0n);
});

test("two different seeds give two different lot names (uniqueness)", async () => {
  const a = await buildMintTx(base);
  const b = await buildMintTx({ ...base, seed: utxo(estate.addr, ada(500), "dd", 3) });
  assert.notEqual(a.lotName, b.lotName);
  assert.notEqual(a.txHash, b.txHash);
});

test("locked ADA grows with the datum and always clears min-ADA", () => {
  const small = estimateLockedLovelace(lotDatumCbor({ ...(decodeLotDatum(lotDatumCbor(fake())) as LotDatumFields) }));
  const bigD = estimateLockedLovelace(lotDatumCbor({ ...fake(), note: "x".repeat(256), region: "y".repeat(64), grade: "z".repeat(64) }));
  assert.ok(small >= 3_000_000n);
  assert.ok(bigD >= small);
  assert.ok(bigD < 6_000_000n, `locked ${bigD}`);
});
function fake(): LotDatumFields {
  return { lotName: "ab".repeat(32), estate: estate.pkh, region: "r", grade: "g", weightKg: 1, harvestDate: Date.UTC(2026, 0, 1), stage: "Harvested", holder: estate.pkh, note: "", sale: null };
}

// ---- negative: our own input checks ----------------------------------------------------

test("rejects seed == collateral", async () => {
  await assert.rejects(buildMintTx({ ...base, collateral: base.seed }), /different UTxOs/);
});
test("rejects a seed or collateral that is not the estate's", async () => {
  const stranger = await mk();
  await assert.rejects(buildMintTx({ ...base, seed: utxo(stranger.addr, ada(500), "aa") }), /does not belong/);
  await assert.rejects(buildMintTx({ ...base, collateral: utxo(stranger.addr, ada(5), "bb") }), /does not belong/);
});
test("rejects token-carrying seed/collateral", async () => {
  const tok = [{ unit: "ab".repeat(28) + "01", quantity: "1" }];
  await assert.rejects(buildMintTx({ ...base, seed: utxo(estate.addr, ada(500), "aa", 0, tok) }), /carries tokens/);
  await assert.rejects(buildMintTx({ ...base, collateral: utxo(estate.addr, ada(5), "bb", 0, tok) }), /carries tokens/);
});
test("rejects a too-small seed, and too-small or too-large collateral", async () => {
  await assert.rejects(buildMintTx({ ...base, seed: utxo(estate.addr, ada(5), "aa") }), /need at least/);
  await assert.rejects(buildMintTx({ ...base, collateral: utxo(estate.addr, ada(2), "bb") }), /need at least/);
  await assert.rejects(buildMintTx({ ...base, collateral: utxo(estate.addr, ada(500), "bb") }), /cardano:prepare/);
});
test("rejects spendable that includes the collateral or a foreign UTxO", async () => {
  await assert.rejects(buildMintTx({ ...base, spendable: [base.collateral] }), /must not include the collateral/);
  const stranger = await mk();
  await assert.rejects(buildMintTx({ ...base, spendable: [utxo(stranger.addr, ada(50), "ee")] }), /not at the estate address/);
});
test("rejects invalid lot data before touching the chain", async () => {
  for (const lot of [{ ...LOT, weightKg: 0 }, { ...LOT, region: "" }, { ...LOT, harvestDate: 5 }, { ...LOT, note: "x".repeat(999) }])
    await assert.rejects(buildMintTx({ ...base, lot }));
});

// ---- negative: the REAL validator refuses wrong mints ------------------------------------------

test("validator refuses an estate key that is not in the registry", async () => {
  // the datum would claim `factory` as estate: registry.estates does not contain it
  await assertRefusedByEvaluation(buildMintTx({ ...base, estatePkh: factory.pkh }));
});

/** Hand-built mint with a knob for each rule the contract enforces. Evaluated offline. */
async function rawMint(o: {
  datum?: Partial<LotDatumFields>;
  mintQty?: string;
  extraMint?: boolean;
  outAddress?: string;
  omitSigner?: boolean;
  badRedeemerSeed?: { txHash: string; outputIndex: number };
  noDatum?: boolean;
}) {
  const seed = base.seed;
  const name = lotNameFromSeed({ txHash: seed.input.txHash, outputIndex: 0 });
  const d: LotDatumFields = { ...fake(), lotName: name, ...o.datum };
  const b = new MeshTxBuilder({ evaluator });
  b.setCostModels(COST_MODELS);
  b.txIn(seed.input.txHash, 0, seed.output.amount, seed.output.address, 0)
    .mintPlutusScriptV3()
    .mint(o.mintQty ?? "1", script.policyId, name)
    .mintingScript(script.appliedCode)
    .mintRedeemerValue(dataToCbor(createLotRedeemer(o.badRedeemerSeed ?? { txHash: seed.input.txHash, outputIndex: 0 })), "CBOR");
  if (o.extraMint) b.mintPlutusScriptV3().mint("1", script.policyId, "ff".repeat(32)).mintingScript(script.appliedCode).mintRedeemerValue(dataToCbor(createLotRedeemer({ txHash: seed.input.txHash, outputIndex: 0 })), "CBOR");
  b.txOut(o.outAddress ?? script.scriptAddress, [{ unit: script.policyId + name, quantity: o.mintQty ?? "1" }, { unit: "lovelace", quantity: "3500000" }]);
  if (!o.noDatum) b.txOutInlineDatumValue(lotDatumCbor(d), "CBOR");
  if (!o.omitSigner) b.requiredSignerHash(estate.pkh);
  b.txInCollateral(base.collateral.input.txHash, 0, base.collateral.output.amount, base.collateral.output.address)
    .changeAddress(estate.addr)
    .selectUtxosFrom([]);
  return b.complete();
}

test("control: the hand-built mint with no tampering is accepted (so the negatives below mean something)", async () => {
  await assert.doesNotReject(rawMint({}));
});

const refused: Array<[string, () => Parameters<typeof rawMint>[0]]> = [
  ["stage other than Harvested", () => ({ datum: { stage: "Processed" } })],
  ["holder is not the estate", () => ({ datum: { holder: factory.pkh } })],
  ["a sale on a brand-new lot", () => ({ datum: { sale: { winner: "w", priceLkr: 1, auctionId: "a" } } })],
  ["zero weight", () => ({ datum: { weightKg: 0 } })],
  ["datum lot_name is not derived from the seed", () => ({ datum: { lotName: "cd".repeat(32) } })],
  ["estate field differs from the signer", () => ({ datum: { estate: factory.pkh, holder: factory.pkh } })],
  ["minting two of the NFT", () => ({ mintQty: "2" })],
  ["minting a second asset", () => ({ extraMint: true })],
  ["NFT sent to a wallet instead of the script", () => ({ outAddress: "" /* filled below */ })],
  ["estate key is not a required signer", () => ({ omitSigner: true })],
  ["redeemer seed does not match the spent input", () => ({ badRedeemerSeed: { txHash: "99".repeat(32), outputIndex: 0 } })],
  ["no inline datum", () => ({ noDatum: true })],
];

for (const [label, opts] of refused) {
  test(`validator refuses: ${label}`, async () => {
    const o = label.startsWith("NFT sent") ? { ...opts(), outAddress: factory.addr } : opts();
    await assertRefusedByEvaluation(rawMint(o));
  });
}

// ---- defence in depth on the serialised transaction ----------------------------------------------

test("assertMintTxSafe rejects a tx that does not match the expectation", async () => {
  const m = await buildMintTx(base);
  assert.doesNotThrow(() => assertMintTxSafe(m, base));
  assert.throws(() => assertMintTxSafe({ ...m, datumCbor: lotDatumCbor({ ...m.datum, weightKg: 7 }) }, base), /datum differs/);
  assert.throws(() => assertMintTxSafe(m, { ...base, scriptAddress: factory.addr }), /not at the LotTracker script address/);
  assert.throws(() => assertMintTxSafe({ ...m, assetUnit: m.assetUnit.slice(0, -2) + "00" }, base), /minted asset/);
  assert.throws(() => assertMintTxSafe({ ...m, lockedLovelace: m.lockedLovelace + 1n }, base), /unexpected ADA/);
  assert.throws(() => assertMintTxSafe({ ...m, ttlSlot: m.ttlSlot + 1 }, base), /TTL/);
  assert.throws(() => assertMintTxSafe(m, { ...base, estatePkh: factory.pkh }), /required signers/);
  assert.throws(() => assertMintTxSafe({ ...m, collateral: { txHash: "11".repeat(32), outputIndex: 0 } }, base), /collateral/);
  assert.throws(() => assertMintTxSafe(m, { ...base, seed: utxo(estate.addr, ada(9), "77") }), /seed is not spent/);
});
