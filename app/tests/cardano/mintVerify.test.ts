import test from "node:test";
import assert from "node:assert/strict";
import { lotDatumCbor, type LotDatumFields } from "../../src/lib/cardano/codecs";
import { lotNameFromSeed } from "../../src/lib/cardano/lotName";
import { verifyLot, type LotReader, type VerifyContext } from "../../scripts/cardano/mintVerify";

const POLICY = "78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c73";
const SCRIPT = "addr_test1wpu0dhwdlztwga76wyxdkahcaanqpj9jhp4y0455hk3ecuck8pzra";
const ESTATE = "4021d3c8891f2746df715f8aa712a170b9d9794cdec955ef42f7e337";
const FACTORY = "7b66d3687cee7614da46b43a4ca70e918b2805a46b5f3141eafaaef6";
const SEED = { txHash: "5eed".repeat(16), outputIndex: 0 };
const NAME = lotNameFromSeed(SEED);
const UNIT = POLICY + NAME;
const MINT_TX = "ab".repeat(32);
const CTX: VerifyContext = { policyId: POLICY, scriptAddress: SCRIPT, estatePkh: ESTATE };

const datum = (over: Partial<LotDatumFields> = {}): LotDatumFields => ({
  lotName: NAME, estate: ESTATE, region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20),
  stage: "Harvested", holder: ESTATE, note: "", sale: null, ...over,
});

type Over = { [K in keyof LotReader]?: LotReader[K] };
function reader(over: Over = {}): LotReader {
  const cbor = lotDatumCbor(datum());
  return {
    assetInfo: async () => ({ unit: UNIT, policyId: POLICY, quantity: 1n, mintOrBurnCount: 1, initialMintTxHash: MINT_TX }),
    assetTransactions: async () => [{ txHash: MINT_TX, blockHeight: 10, blockTime: 1 }],
    addressUtxosWithAsset: async () => [{ input: { txHash: MINT_TX, outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "3500000" }, { unit: UNIT, quantity: "1" }], plutusData: cbor } }],
    txUtxos: async () => ({
      inputs: [{ txHash: SEED.txHash, outputIndex: 0, address: "estate", collateral: false }, { txHash: "cc".repeat(32), outputIndex: 1, address: "estate", collateral: true }],
      outputs: [{ outputIndex: 0, address: SCRIPT, amount: [{ unit: "lovelace", quantity: "3500000" }, { unit: UNIT, quantity: "1" }], inlineDatum: cbor, collateral: false }],
    }),
    txDetail: async () => ({ block: "blk", blockHeight: 10, slot: 5, fee: 200000n, validContract: true }),
    ...over,
  };
}
const failing = (r: Awaited<ReturnType<typeof verifyLot>>) => r.checks.filter((c) => !c.ok).map((c) => c.name);

test("a correct mint passes every check, with and without expectations", async () => {
  const bare = await verifyLot(reader(), CTX, NAME);
  assert.ok(bare.ok, JSON.stringify(failing(bare)));
  const full = await verifyLot(reader(), CTX, NAME, { txHash: MINT_TX, datum: datum(), seed: SEED });
  assert.ok(full.ok, JSON.stringify(failing(full)));
  assert.ok(full.checks.length > bare.checks.length);
  assert.deepEqual(full.datum, datum());
});

test("unknown asset: single failing check, nothing else attempted", async () => {
  const r = await verifyLot(reader({ assetInfo: async () => null }), CTX, NAME);
  assert.equal(r.ok, false);
  assert.deepEqual(failing(r), ["asset exists on chain"]);
});

const cases: Array<[string, Over, RegExp]> = [
  ["wrong policy", { assetInfo: async () => ({ unit: UNIT, policyId: "00".repeat(28), quantity: 1n, mintOrBurnCount: 1, initialMintTxHash: MINT_TX }) }, /policy id/],
  ["supply 2", { assetInfo: async () => ({ unit: UNIT, policyId: POLICY, quantity: 2n, mintOrBurnCount: 1, initialMintTxHash: MINT_TX }) }, /supply/],
  ["burned or re-minted", { assetInfo: async () => ({ unit: UNIT, policyId: POLICY, quantity: 1n, mintOrBurnCount: 2, initialMintTxHash: MINT_TX }) }, /never burned/],
  ["NFT not at the script", { addressUtxosWithAsset: async () => [] }, /locked at the LotTracker/],
  ["NFT at two UTxOs", { addressUtxosWithAsset: async () => { const r = await reader().addressUtxosWithAsset(SCRIPT, UNIT); return [r[0], r[0]]; } }, /locked at the LotTracker/],
  ["no inline datum", { addressUtxosWithAsset: async () => { const r = await reader().addressUtxosWithAsset(SCRIPT, UNIT); r[0].output.plutusData = undefined; return r; } }, /inline datum present/],
  ["garbage datum", { addressUtxosWithAsset: async () => { const r = await reader().addressUtxosWithAsset(SCRIPT, UNIT); r[0].output.plutusData = "d87980"; return r; } }, /decodes as a LotDatum/],
  ["datum names a different lot", { addressUtxosWithAsset: async () => { const r = await reader().addressUtxosWithAsset(SCRIPT, UNIT); r[0].output.plutusData = lotDatumCbor(datum({ lotName: "cd".repeat(32) })); return r; } }, /lot_name equals/],
  ["datum has an unregistered estate", { addressUtxosWithAsset: async () => { const r = await reader().addressUtxosWithAsset(SCRIPT, UNIT); r[0].output.plutusData = lotDatumCbor(datum({ estate: FACTORY, holder: FACTORY })); return r; } }, /registered estate/],
  ["no input hashes to the name", { txUtxos: async () => ({ inputs: [{ txHash: "99".repeat(32), outputIndex: 0, address: "e", collateral: false }], outputs: (await reader().txUtxos(MINT_TX))!.outputs }) }, /uniqueness proof/],
  ["only a COLLATERAL input matches the name", { txUtxos: async () => ({ inputs: [{ txHash: SEED.txHash, outputIndex: 0, address: "e", collateral: true }], outputs: (await reader().txUtxos(MINT_TX))!.outputs }) }, /uniqueness proof/],
  ["minting output is not at the script", { txUtxos: async () => { const t = (await reader().txUtxos(MINT_TX))!; t.outputs[0].address = "addr_test1other"; return t; } }, /output with the NFT is at the script/],
  ["minting output was not Harvested", { txUtxos: async () => { const t = (await reader().txUtxos(MINT_TX))!; t.outputs[0].inlineDatum = lotDatumCbor(datum({ stage: "Processed", holder: FACTORY })); return t; } }, /valid initial state/],
  ["tx unreadable", { txUtxos: async () => null }, /readable/],
  ["scripts did not validate / not in a block", { txDetail: async () => null }, /in a block/],
  ["history does not start with the mint", { assetTransactions: async () => [{ txHash: "dd".repeat(32), blockHeight: 1, blockTime: 1 }] }, /history/],
  ["no history", { assetTransactions: async () => [] }, /history/],
];
for (const [label, over, re] of cases) {
  test(`fails: ${label}`, async () => {
    const r = await verifyLot(reader(over), CTX, NAME);
    assert.equal(r.ok, false, `expected failure for "${label}"`);
    assert.ok(failing(r).some((n) => re.test(n)), `failing checks were ${JSON.stringify(failing(r))}`);
  });
}

test("expectations: wrong tx, wrong seed and a different datum are each caught", async () => {
  assert.ok(failing(await verifyLot(reader(), CTX, NAME, { txHash: "ee".repeat(32) })).some((n) => /expected transaction/.test(n)));
  assert.ok(failing(await verifyLot(reader(), CTX, NAME, { seed: { txHash: "ff".repeat(32), outputIndex: 0 } })).some((n) => /expected seed/.test(n)));
  assert.ok(failing(await verifyLot(reader(), CTX, NAME, { datum: datum({ weightKg: 1 }) })).some((n) => /we submitted/.test(n)));
});

test("a later stage is fine as long as the origin fields are unchanged", async () => {
  const later = lotDatumCbor(datum({ stage: "Processed", holder: FACTORY, note: "dried" }));
  const r = await verifyLot(reader({ addressUtxosWithAsset: async () => { const x = await reader().addressUtxosWithAsset(SCRIPT, UNIT); x[0].output.plutusData = later; return x; } }), CTX, NAME);
  assert.ok(r.ok, JSON.stringify(failing(r)));
  const tampered = lotDatumCbor(datum({ stage: "Processed", holder: FACTORY, weightKg: 9999 }));
  const t = await verifyLot(reader({ addressUtxosWithAsset: async () => { const x = await reader().addressUtxosWithAsset(SCRIPT, UNIT); x[0].output.plutusData = tampered; return x; } }), CTX, NAME);
  assert.ok(failing(t).some((n) => /origin fields/.test(n)));
});

test("malformed lot name is rejected before any read", async () => {
  await assert.rejects(verifyLot(reader({ assetInfo: async () => { throw new Error("must not be called"); } }), CTX, "xyz"), /64 lowercase hex/);
});

test("a failing provider throws instead of reporting a lot as missing", async () => {
  await assert.rejects(verifyLot(reader({ assetInfo: async () => { throw new Error("HTTP 403"); } }), CTX, NAME), /403/);
});
