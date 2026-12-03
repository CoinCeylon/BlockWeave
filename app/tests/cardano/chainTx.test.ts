// D7b server half, offline: the REAL builders and the REAL compiled validator (Scalus) prepare unsigned
// transactions for a wallet; a throwaway MeshWallet signs them exactly like a CIP-30 wallet does
// (witness set only, partialSign=true); then the server merges the witness and "submits" to a fake node.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  MeshWallet, deserializeAddress, resolveTxHash, type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus, deserializeTx } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, type Blueprint, type Registry, type RoleName } from "../../src/lib/cardano/script";
import { identify, prepareAdvance, prepareMint, signToken, submitSigned, txStatus, TxRequestError, witnessKeyHashes, type TxContext, type TxReader } from "../../src/lib/cardano/chainTx";
import { lotDatumCbor, type LotDatumFields } from "../../src/lib/cardano/codecs";
import { httpError } from "../../src/lib/cardano/chainApi";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const NOW = Date.UTC(2026, 11, 3, 12);
const LOT = { region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20), note: "First flush" };

type W = { w: MeshWallet; addr: string; pkh: string };
const mk = async (): Promise<W> => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  return { w, addr, pkh: deserializeAddress(addr).pubKeyHash };
};
const utxo = (address: string, lovelace: string, h: string, i = 0): UTxO => ({ input: { txHash: h.repeat(32).slice(0, 64), outputIndex: i }, output: { address, amount: [{ unit: "lovelace", quantity: lovelace }] } });

async function world() {
  const [estate, factory, broker, auctioneer, exporter, stranger] = await Promise.all([mk(), mk(), mk(), mk(), mk(), mk()]);
  const reg: Registry = { estate: [estate.pkh], factory: [factory.pkh], broker: [broker.pkh], auctioneer: [auctioneer.pkh], exporter: [exporter.pkh] };
  const script = deriveScript(lotTrackerCode(bp), reg);
  const roleKeys = Object.fromEntries(Object.entries(reg).map(([k, v]) => [k, v[0]])) as Record<RoleName, string>;
  const wallets = { estate, factory, broker, auctioneer, exporter, stranger };

  // every wallet: one 5 tADA collateral UTxO and one big UTxO
  const chain: UTxO[] = [];
  let n = 0;
  for (const w of Object.values(wallets)) {
    chain.push(utxo(w.addr, "5000000", String(n).padStart(2, "0") + "a", 0));
    chain.push(utxo(w.addr, "9000000000", String(n).padStart(2, "0") + "b", 0));
    n++;
  }
  const scalus = new OfflineEvaluatorScalus({ fetchUTxOs: async () => { throw new Error("no chain"); } } as any, "preprod", undefined, COST_MODELS);
  const state = { utxos: chain, submitted: [] as string[], slot: 100, confirmed: new Set<string>() };

  const reader: TxReader = {
    addressUtxos: async (a) => state.utxos.filter((u) => u.output.address === a),
    addressUtxosWithAsset: async (a, unit) => state.utxos.filter((u) => u.output.address === a && u.output.amount.some((x) => x.unit === unit)),
    protocolParams: async () => ({ epoch: 1, params: { coinsPerUtxoSize: 4310 }, costModels: COST_MODELS }),
    tip: async () => ({ slot: state.slot, height: 1 }),
    txDetail: async (h) => (state.confirmed.has(h) ? { block: "blk", blockHeight: 1, slot: state.slot, fee: 1n, validContract: true } : null),
    submitTx: async (tx) => { state.submitted.push(tx); return resolveTxHash(tx); },
  };
  const ctx: TxContext = {
    policyId: script.policyId, scriptAddress: script.scriptAddress, appliedCode: script.appliedCode, roleKeys, secret: "test-secret-0123456789",
    evaluator: { evaluateTx: (tx, extra, chained) => scalus.evaluateTx(tx, [...(extra ?? []), ...state.utxos], chained) },
  };
  return { wallets, script, reader, ctx, state };
}

/** What a CIP-30 wallet does: returns ONLY a witness set. */
const walletSigns = (w: W, unsignedTx: string) => w.w.signTx(unsignedTx, true, false);

/** Applies a submitted transaction to the fake chain, so the next step sees the new lot UTxO. */
function land(state: { utxos: UTxO[]; confirmed: Set<string> }, signed: string) {
  const id = resolveTxHash(signed);
  const body: any = deserializeTx(signed).body();
  const spent = new Set(Array.from(body.inputs().values() as Iterable<any>).map((i: any) => `${i.transactionId()}#${i.index()}`));
  state.utxos = state.utxos.filter((u) => !spent.has(`${u.input.txHash}#${u.input.outputIndex}`));
  Array.from(body.outputs() as Iterable<any>).forEach((o: any, i: number) => {
    const ma: Map<string, bigint> | undefined = o.amount().multiasset();
    state.utxos.push({
      input: { txHash: id, outputIndex: i },
      output: {
        address: o.address().toBech32(),
        amount: [{ unit: "lovelace", quantity: String(o.amount().coin()) }, ...Array.from((ma ?? new Map()).entries()).map(([unit, q]) => ({ unit: String(unit), quantity: String(q) }))],
        plutusData: o.datum()?.asInlineData()?.toCbor(),
      },
    });
  });
  state.confirmed.add(id);
}

const rejects = async (p: Promise<unknown>, status: number, re: RegExp) => {
  await assert.rejects(p, (e: unknown) => e instanceof TxRequestError && e.status === status && re.test(e.message), `expected TxRequestError ${status} ${re}`);
};

test("identify: reads the payment key hash and the role from a Preprod address", async () => {
  const { wallets, ctx } = await world();
  assert.deepEqual(identify(wallets.factory.addr, ctx.roleKeys), { address: wallets.factory.addr, pkh: wallets.factory.pkh, role: "factory" });
  assert.equal(identify(wallets.stranger.addr, ctx.roleKeys).role, null);
  for (const bad of [undefined, 42, "", "addr1qxyz", "stake_test1uz", ctx.scriptAddress.replace("addr_test1", "addr1")])
    assert.throws(() => identify(bad, ctx.roleKeys), TxRequestError);
  // a script address carries no payment key
  assert.throws(() => identify(ctx.scriptAddress, ctx.roleKeys), TxRequestError);
});

test("mint: the estate wallet gets an unsigned tx the validator accepted; the witness merges and submits", async () => {
  const { wallets, reader, ctx, state } = await world();
  const p = await prepareMint(reader, ctx, { address: wallets.estate.addr, lot: LOT }, NOW);
  assert.equal(p.kind, "mint");
  assert.equal(p.role, "estate");
  assert.equal(resolveTxHash(p.unsignedTx), p.txHash);
  assert.equal(p.token, signToken(ctx.secret, p.txHash));
  assert.ok(p.ttlSlot > 0 && BigInt(p.feeLovelace) > 0n && BigInt(p.feeLovelace) <= 1_000_000n);
  assert.ok(p.summary.some((l) => l.includes("Nuwara Eliya")));

  const witness = await walletSigns(wallets.estate, p.unsignedTx);
  assert.deepEqual(witnessKeyHashes(witness), [wallets.estate.pkh]);
  const out = await submitSigned(reader, ctx, { unsignedTx: p.unsignedTx, witnessSet: witness, token: p.token });
  assert.equal(out.txHash, p.txHash);
  assert.equal(state.submitted.length, 1);
  assert.equal(resolveTxHash(state.submitted[0]), p.txHash);
  // the submitted tx now carries the estate's vkey witness
  const ws: any = (deserializeTx(state.submitted[0]) as any).witnessSet();
  assert.equal(Array.from(ws.vkeys().values()).length, 1);
});

test("mint: only the registered estate wallet can mint", async () => {
  const { wallets, reader, ctx } = await world();
  await rejects(prepareMint(reader, ctx, { address: wallets.factory.addr, lot: LOT }, NOW), 409, /This wallet is the factory/);
  await rejects(prepareMint(reader, ctx, { address: wallets.stranger.addr, lot: LOT }, NOW), 409, /not the registered estate wallet/);
  await rejects(prepareMint(reader, ctx, { address: "nonsense", lot: LOT }, NOW), 400, /Preprod address/);
  await rejects(prepareMint(reader, ctx, { address: wallets.estate.addr, lot: { ...LOT, region: undefined } as any }, NOW), 400, /needs a region/);
});

test("mint: a wallet with no collateral-sized UTxO, or no funds, gets a plain explanation", async () => {
  const { wallets, reader, ctx, state } = await world();
  // only the big UTxO: needs a separate collateral
  state.utxos = state.utxos.filter((u) => !(u.output.address === wallets.estate.addr && u.output.amount[0].quantity === "5000000"));
  await rejects(prepareMint(reader, ctx, { address: wallets.estate.addr, lot: LOT }, NOW), 409, /no separate collateral UTxO/);
  // nothing at all
  state.utxos = state.utxos.filter((u) => u.output.address !== wallets.estate.addr);
  await rejects(prepareMint(reader, ctx, { address: wallets.estate.addr, lot: LOT }, NOW), 409, /Fund this wallet/);
});

test("mint: invalid lot data is refused by the builder (422), not sent to the wallet", async () => {
  const { wallets, reader, ctx } = await world();
  await rejects(prepareMint(reader, ctx, { address: wallets.estate.addr, lot: { ...LOT, weightKg: -5 } }, NOW), 422, /Could not build the mint/);
});

test("the whole journey through the server API: mint, then each role advances in turn", async () => {
  const { wallets, reader, ctx, state } = await world();
  const run = async (w: W, p: Awaited<ReturnType<typeof prepareMint>>) => {
    const witness = await walletSigns(w, p.unsignedTx);
    await submitSigned(reader, ctx, { unsignedTx: p.unsignedTx, witnessSet: witness, token: p.token });
    // the wallet's witness, merged by the server, is what reached the node
    land(state, state.submitted[state.submitted.length - 1]);
  };
  const minted = await prepareMint(reader, ctx, { address: wallets.estate.addr, lot: LOT }, NOW);
  await run(wallets.estate, minted);

  const steps: [W, string, { note: string; sale?: { winner: string; priceLkr: number; auctionId: string } }][] = [
    [wallets.factory, "Processed", { note: "CTC, 1180 kg" }],
    [wallets.broker, "Brokered", { note: "Lot 42" }],
    [wallets.auctioneer, "Sold", { note: "", sale: { winner: "buyer-7", priceLkr: 1450, auctionId: "a1" } }],
    [wallets.exporter, "Exported", { note: "HAM, container 7" }],
  ];
  for (const [w, to, advance] of steps) {
    const p = await prepareAdvance(reader, ctx, { address: w.addr, lotName: minted.lotName, advance }, NOW);
    assert.equal(p.kind, "advance");
    assert.ok(p.summary[0].includes(`→ ${to}`), p.summary[0]);
    await run(w, p);
  }
  // the lot is at the end: nothing can follow Exported
  await rejects(prepareAdvance(reader, ctx, { address: wallets.exporter.addr, lotName: minted.lotName, advance: { note: "" } }, NOW), 409, /already Exported/);
});

test("advance: only the role the next stage requires can build the checkpoint", async () => {
  const { wallets, reader, ctx, state } = await world();
  const m = await prepareMint(reader, ctx, { address: wallets.estate.addr, lot: LOT }, NOW);
  await submitSigned(reader, ctx, { unsignedTx: m.unsignedTx, witnessSet: await walletSigns(wallets.estate, m.unsignedTx), token: m.token });
  land(state, state.submitted[0]);

  const lotName = m.lotName;
  await rejects(prepareAdvance(reader, ctx, { address: wallets.broker.addr, lotName, advance: { note: "" } }, NOW), 409, /must be signed by the factory\. This wallet is the broker/);
  await rejects(prepareAdvance(reader, ctx, { address: wallets.stranger.addr, lotName, advance: { note: "" } }, NOW), 409, /not a registered role/);
  await rejects(prepareAdvance(reader, ctx, { address: wallets.factory.addr, lotName: "ab".repeat(32), advance: { note: "" } }, NOW), 409, /No passport found/);
  await rejects(prepareAdvance(reader, ctx, { address: wallets.factory.addr, lotName: "not-hex", advance: { note: "" } }, NOW), 400, /64 lowercase hex/);
  // a sale cannot ride along on a non-Sold checkpoint
  await rejects(prepareAdvance(reader, ctx, { address: wallets.factory.addr, lotName, advance: { note: "", sale: { winner: "w", priceLkr: 10, auctionId: "a" } } }, NOW), 422, /only be recorded at the Sold step/);
});

test("advance: a lot UTxO with a broken datum is reported, not built", async () => {
  const { wallets, reader, ctx, state } = await world();
  const d: LotDatumFields = { lotName: "cd".repeat(32), estate: wallets.estate.pkh, region: "r", grade: "g", weightKg: 1, harvestDate: 1, stage: "Harvested", holder: wallets.estate.pkh, note: "", sale: null };
  state.utxos.push({ input: { txHash: "99".repeat(32), outputIndex: 0 }, output: { address: ctx.scriptAddress, amount: [{ unit: "lovelace", quantity: "4000000" }, { unit: ctx.policyId + "ee".repeat(32), quantity: "1" }], plutusData: lotDatumCbor(d) } });
  await rejects(prepareAdvance(reader, ctx, { address: wallets.factory.addr, lotName: "ee".repeat(32), advance: { note: "" } }, NOW), 422, /lot_name does not match/);
});

test("submit: refuses a transaction this server did not prepare, a wrong or missing token, and bad input", async () => {
  const { wallets, reader, ctx, state } = await world();
  const p = await prepareMint(reader, ctx, { address: wallets.estate.addr, lot: LOT }, NOW);
  const witness = await walletSigns(wallets.estate, p.unsignedTx);
  const base = { unsignedTx: p.unsignedTx, witnessSet: witness };
  await rejects(submitSigned(reader, ctx, { ...base, token: undefined }), 409, /did not prepare/);
  await rejects(submitSigned(reader, ctx, { ...base, token: "00".repeat(32) }), 409, /did not prepare/);
  await rejects(submitSigned(reader, ctx, { ...base, token: p.token.toUpperCase() }), 409, /did not prepare/);
  // a token for another tx does not unlock this one; and a different secret does not either
  const other = await prepareMint(reader, { ...ctx, secret: "another-secret-xxxxxxxx" }, { address: wallets.estate.addr, lot: { ...LOT, note: "x" } }, NOW);
  await rejects(submitSigned(reader, ctx, { ...base, token: other.token }), 409, /did not prepare/);
  await rejects(submitSigned(reader, ctx, { unsignedTx: "zz", witnessSet: witness, token: p.token }), 400, /as hex/);
  await rejects(submitSigned(reader, ctx, { unsignedTx: p.unsignedTx, witnessSet: 5, token: p.token }), 400, /as hex/);
  await rejects(submitSigned(reader, ctx, { unsignedTx: "abcd", witnessSet: witness, token: p.token }), 400, /could not be read/);
  assert.equal(state.submitted.length, 0, "nothing reached the node");
});

test("submit: a witness from the wrong key, or garbage, is refused before the node sees anything", async () => {
  const { wallets, reader, ctx, state } = await world();
  const p = await prepareMint(reader, ctx, { address: wallets.estate.addr, lot: LOT }, NOW);
  const wrong = await walletSigns(wallets.stranger, p.unsignedTx);
  await rejects(submitSigned(reader, ctx, { unsignedTx: p.unsignedTx, witnessSet: wrong, token: p.token }), 409, /different key/);
  await rejects(submitSigned(reader, ctx, { unsignedTx: p.unsignedTx, witnessSet: "a0", token: p.token }), 409, /different key/); // empty witness set
  await rejects(submitSigned(reader, ctx, { unsignedTx: p.unsignedTx, witnessSet: "ffff", token: p.token }), 400, /could not be read/);
  assert.equal(state.submitted.length, 0);
});

test("submit: a node refusal surfaces as the node's own error; an id mismatch is refused", async () => {
  const { wallets, reader, ctx } = await world();
  const p = await prepareMint(reader, ctx, { address: wallets.estate.addr, lot: LOT }, NOW);
  const witness = await walletSigns(wallets.estate, p.unsignedTx);
  class BlockfrostError extends Error { constructor(m: string, readonly status?: number) { super(m); } }
  const refusing: typeof reader = { ...reader, submitTx: async () => { throw new BlockfrostError("Transaction rejected (HTTP 400): BadInputsUTxO", 400); } };
  await assert.rejects(submitSigned(refusing, ctx, { unsignedTx: p.unsignedTx, witnessSet: witness, token: p.token }), /BadInputsUTxO/);
  const lying: typeof reader = { ...reader, submitTx: async () => "ab".repeat(32) };
  await rejects(submitSigned(lying, ctx, { unsignedTx: p.unsignedTx, witnessSet: witness, token: p.token }), 422, /expected/);
});

test("txStatus: confirmed, pending, and expired only once the tip has passed the TTL", async () => {
  const { reader, state } = await world();
  const h = "ab".repeat(32);
  assert.deepEqual(await txStatus(reader, h, 500), { state: "pending" });
  state.slot = 500;
  assert.deepEqual(await txStatus(reader, h, 500), { state: "expired" });
  state.confirmed.add(h);
  assert.deepEqual(await txStatus(reader, h, 500), { state: "confirmed", validContract: true, block: "blk" });
  assert.deepEqual(await txStatus(reader, "cd".repeat(32), 0), { state: "pending" }); // no usable TTL: never claims expiry
  await rejects(txStatus(reader, "xyz", 1), 400, /64 hex/);
});

test("httpError maps request problems to their status and never echoes the secret", () => {
  assert.deepEqual(httpError(new TxRequestError("nope", 409), ["s3cr3t"]), { status: 409, error: "nope" });
  assert.deepEqual(httpError(new TxRequestError("has s3cr3t inside", 422), ["s3cr3t"]), { status: 422, error: "has [redacted] inside" });
  class BlockfrostError extends Error { constructor(m: string, readonly status?: number) { super(m); } }
  assert.equal(httpError(new BlockfrostError("Transaction rejected (HTTP 400): bad", 400)).status, 422);
  assert.equal(httpError(new BlockfrostError("Blockfrost request failed (HTTP 403)", 403)).status, 502);
  assert.equal(httpError(new BlockfrostError("rate limited", 429)).status, 502);
  assert.equal(httpError(new Error("boom with s3cr3t"), ["s3cr3t"]).error, "Unexpected error while reading the chain.");
});
