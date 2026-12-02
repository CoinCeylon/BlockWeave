import test from "node:test";
import assert from "node:assert/strict";
import { StrictBlockfrost, type FetchLike } from "../../scripts/cardano/blockfrost";

const KEY = "preprodSECRETKEY1234567890abcdef";
const res = (status: number, body: unknown = []) => ({ status, ok: status >= 200 && status < 300, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
const mk = (impl: FetchLike, retries = 2) => new StrictBlockfrost({ projectId: KEY, fetchImpl: impl, sleep: async () => {}, retries });

const models = () => ({
  PlutusV1: Array.from({ length: 166 }, (_, i) => i + 1),
  PlutusV2: Array.from({ length: 175 }, (_, i) => i + 1),
  PlutusV3: Array.from({ length: 297 }, (_, i) => i + 1),
});
const params = (over: Record<string, unknown> = {}) => ({
  epoch: 280, min_fee_a: 44, min_fee_b: 155381, price_mem: 0.0577, price_step: 0.0000721, coins_per_utxo_size: "4310",
  max_tx_size: 16384, max_val_size: "5000", collateral_percent: 150, max_collateral_inputs: 3, max_tx_ex_mem: "14000000",
  max_tx_ex_steps: "10000000000", cost_models_raw: models(), ...over,
});

// ---- protocol params ----------------------------------------------------------------------

test("protocolParams maps the fields and returns [V1, V2, V3] cost models", async () => {
  const r = await mk(async () => res(200, params())).protocolParams();
  assert.equal(r.epoch, 280);
  assert.equal(r.params.minFeeA, 44);
  assert.equal(r.params.coinsPerUtxoSize, 4310);
  assert.equal(r.params.maxTxExMem, "14000000");
  assert.deepEqual(r.costModels.map((m) => m.length), [166, 175, 297]);
});

test("protocolParams falls back to the legacy coins_per_utxo_word name", async () => {
  const p: any = params(); delete p.coins_per_utxo_size; p.coins_per_utxo_word = "4310";
  assert.equal((await mk(async () => res(200, p)).protocolParams()).params.coinsPerUtxoSize, 4310);
});

test("protocolParams refuses missing or malformed data instead of defaulting", async () => {
  const bad: Array<[string, Record<string, unknown>]> = [
    ["no cost models", { cost_models_raw: undefined }],
    ["no PlutusV3", { cost_models_raw: { ...models(), PlutusV3: undefined } }],
    ["short PlutusV3", { cost_models_raw: { ...models(), PlutusV3: [1, 2, 3] } }],
    ["non-numeric model", { cost_models_raw: { ...models(), PlutusV2: Array(175).fill("x") } }],
    ["no min_fee_a", { min_fee_a: undefined }],
    ["NaN price", { price_mem: "abc" }],
    ["no max_tx_ex_mem", { max_tx_ex_mem: null }],
  ];
  for (const [label, over] of bad) await assert.rejects(mk(async () => res(200, params(over))).protocolParams(), /Blockfrost/, label);
  await assert.rejects(mk(async () => res(404)).protocolParams(), /no protocol parameters/);
  await assert.rejects(mk(async () => res(500), 0).protocolParams());
});

// ---- tip ----------------------------------------------------------------------------------

test("tip returns slot and height, and rejects an empty answer", async () => {
  assert.deepEqual(await mk(async () => res(200, { slot: 1234, height: 99 })).tip(), { slot: 1234, height: 99 });
  await assert.rejects(mk(async () => res(200, {})).tip(), /no chain tip/);
  await assert.rejects(mk(async () => res(404)).tip(), /no chain tip/);
});

// ---- assets ---------------------------------------------------------------------------------

test("assetInfo: parses, and null for an unknown asset", async () => {
  const r = await mk(async () => res(200, { asset: "p1n1", policy_id: "p1", quantity: "1", mint_or_burn_count: 1, initial_mint_tx_hash: "ab".repeat(32) })).assetInfo("p1n1");
  assert.deepEqual(r, { unit: "p1n1", policyId: "p1", quantity: 1n, mintOrBurnCount: 1, initialMintTxHash: "ab".repeat(32) });
  assert.equal(await mk(async () => res(404)).assetInfo("x"), null);
  await assert.rejects(mk(async () => res(200, { asset: "x" })).assetInfo("x"), /unexpected/);
  await assert.rejects(mk(async () => res(403)).assetInfo("x"), /HTTP 403/);
});

test("assetTransactions paginates oldest-first and rejects malformed rows", async () => {
  const seen: string[] = [];
  const row = (i: number) => ({ tx_hash: String(i).padStart(64, "0"), tx_index: 0, block_height: 100 + i, block_time: 1000 + i });
  const bf = mk(async (url) => {
    seen.push(url);
    const page = Number(new URL(url).searchParams.get("page"));
    assert.equal(new URL(url).searchParams.get("order"), "asc");
    return res(200, page === 1 ? Array.from({ length: 100 }, (_, i) => row(i)) : [row(100)]);
  });
  const r = await bf.assetTransactions("unit");
  assert.equal(r.length, 101);
  assert.equal(r[0].blockHeight, 100);
  assert.equal(seen.length, 2);
  assert.deepEqual(await mk(async () => res(404)).assetTransactions("u"), []);
  await assert.rejects(mk(async () => res(200, [{ nope: 1 }])).assetTransactions("u"), /unexpected/);
});

test("addressUtxosWithAsset parses inline datums", async () => {
  const r = await mk(async (url) => {
    assert.ok(url.includes("/addresses/addr1/utxos/unit1?"));
    return res(200, [{ tx_hash: "ab".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: "unit1", quantity: "1" }], inline_datum: "d87980" }]);
  }).addressUtxosWithAsset("addr1", "unit1");
  assert.equal(r.length, 1);
  assert.equal(r[0].output.plutusData, "d87980");
  assert.deepEqual(await mk(async () => res(404)).addressUtxosWithAsset("a", "u"), []);
});

// ---- tx reads --------------------------------------------------------------------------------

test("txUtxos normalises inputs/outputs and keeps the inline datum", async () => {
  const r = await mk(async () => res(200, {
    hash: "h",
    inputs: [{ address: "addrIn", tx_hash: "aa".repeat(32), output_index: 1, collateral: false }],
    outputs: [{ address: "addrOut", output_index: 0, amount: [{ unit: "lovelace", quantity: "3000000" }], inline_datum: "d87980", collateral: false }, { address: "chg", output_index: 1, amount: [{ unit: "lovelace", quantity: "5" }], inline_datum: null, collateral: false }],
  })).txUtxos("h");
  assert.equal(r!.inputs[0].outputIndex, 1);
  assert.equal(r!.outputs[0].inlineDatum, "d87980");
  assert.equal(r!.outputs[1].inlineDatum, null);
  assert.equal(await mk(async () => res(404)).txUtxos("h"), null);
  await assert.rejects(mk(async () => res(200, { inputs: 1 })).txUtxos("h"), /unexpected/);
});

test("txDetail: null until in a block; reports validity", async () => {
  assert.equal(await mk(async () => res(404)).txDetail("h"), null);
  assert.equal(await mk(async () => res(200, { fees: "1" })).txDetail("h"), null);
  const d = await mk(async () => res(200, { block: "b", block_height: 7, slot: 99, fees: "170000", valid_contract: true })).txDetail("h");
  assert.deepEqual(d, { block: "b", blockHeight: 7, slot: 99, fee: 170000n, validContract: true });
});

// ---- submit ----------------------------------------------------------------------------------

const TX = "84a400" + "ab".repeat(10);
const ID = "cd".repeat(32);

test("submitTx POSTs raw CBOR bytes with the key only in a header", async () => {
  let seen: { url: string; init: any } | undefined;
  const id = await mk(async (url, init) => { seen = { url, init }; return res(200, ID); }).submitTx(TX);
  assert.equal(id, ID);
  assert.ok(seen!.url.endsWith("/tx/submit"));
  assert.equal(seen!.init.method, "POST");
  assert.equal(seen!.init.headers["Content-Type"], "application/cbor");
  assert.equal(seen!.init.headers.project_id, KEY);
  assert.ok(!seen!.url.includes(KEY));
  assert.equal(Buffer.from(seen!.init.body).toString("hex"), TX);
});

test("submitTx surfaces the ledger error for a 400 and never retries it", async () => {
  let calls = 0;
  await assert.rejects(
    mk(async () => { calls++; return res(400, "transaction submit error ... BadInputsUTxO"); }).submitTx(TX),
    (e: Error) => /BadInputsUTxO/.test(e.message) && /400/.test(e.message) && !e.message.includes(KEY),
  );
  assert.equal(calls, 1);
});

test("submitTx retries 5xx/429/network errors, then tells the user to --recover", async () => {
  let n = 0;
  assert.equal(await mk(async () => (++n < 3 ? res(503) : res(200, ID))).submitTx(TX), ID);
  let calls = 0;
  await assert.rejects(mk(async () => { calls++; throw new Error(`boom ${KEY}`); }, 1).submitTx(TX), (e: Error) => /--recover/.test(e.message) && !e.message.includes(KEY));
  assert.equal(calls, 2);
});

test("submitTx rejects non-hex input and an unexpected success body", async () => {
  await assert.rejects(mk(async () => res(200, ID)).submitTx("not hex"), /hex/);
  await assert.rejects(mk(async () => res(200, "nope")).submitTx(TX), /unexpected id/);
});
