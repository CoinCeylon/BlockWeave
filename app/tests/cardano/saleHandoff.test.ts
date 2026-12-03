// D8: the Midnight -> Sold handoff. Pure rules first, then the server (prepareAdvance) with the REAL validator.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  MeshWallet, deserializeAddress, resolveTxHash, type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus, deserializeTx } from "@meshsdk/core-cst";
import { HandoffError, MANUAL_PREFIX, isManualSale, manualAuctionId, manualSale, saleFromAuction, saleProblems } from "../../src/lib/cardano/saleHandoff";
import { deriveScript, lotTrackerCode, type Blueprint, type Registry, type RoleName } from "../../src/lib/cardano/script";
import { prepareAdvance, prepareMint, submitSigned, TxRequestError, type TxContext, type TxReader } from "../../src/lib/cardano/chainTx";
import { decodeLotDatum } from "../../src/lib/cardano/codecs";
import type { AuctionState } from "../../src/lib/types";

const closed = (over: Partial<AuctionState> = {}): AuctionState => ({
  auctionId: "auction-9", lotName: "ab".repeat(32), phase: "CLOSED", reservePriceLkr: 1000, bidCount: 3, commitments: [],
  thresholdLkr: 1400, winner: "bidder-key-7", winningPriceLkr: 1450, ...over,
});
const brokered = { lotName: "ab".repeat(32), stage: "Brokered" };

test("manualAuctionId labels once and never twice", () => {
  assert.equal(manualAuctionId("a-1"), `${MANUAL_PREFIX}a-1`);
  assert.equal(manualAuctionId(`${MANUAL_PREFIX}a-1`), `${MANUAL_PREFIX}a-1`);
  assert.equal(manualAuctionId("  a-1  "), `${MANUAL_PREFIX}a-1`);
});

test("manualSale: labels the id and refuses bad data with every reason", () => {
  const s = manualSale({ winner: " buyer-7 ", priceLkr: 1450, auctionId: "r1" });
  assert.deepEqual(s, { winner: "buyer-7", priceLkr: 1450, auctionId: "demo-manual:r1" });
  assert.ok(isManualSale(s));
  assert.ok(!isManualSale({ auctionId: "auction-9" }));
  assert.ok(!isManualSale(null));
  for (const bad of [
    { winner: "", priceLkr: 10, auctionId: "x" }, { winner: "w", priceLkr: 0, auctionId: "x" }, { winner: "w", priceLkr: -5, auctionId: "x" },
    { winner: "w", priceLkr: 1.5, auctionId: "x" }, { winner: "w", priceLkr: Number.NaN, auctionId: "x" }, { winner: "w", priceLkr: 10, auctionId: "" },
    { winner: "w\u0007", priceLkr: 10, auctionId: "x" }, { winner: "w".repeat(65), priceLkr: 10, auctionId: "x" },
  ]) assert.throws(() => manualSale(bad), HandoffError, JSON.stringify(bad));
  // the label counts toward the 64-byte limit: 52 fits, 53 does not
  assert.doesNotThrow(() => manualSale({ winner: "w", priceLkr: 1, auctionId: "x".repeat(52) }));
  assert.throws(() => manualSale({ winner: "w", priceLkr: 1, auctionId: "x".repeat(53) }), /64/);
  try { manualSale({ winner: "", priceLkr: 0, auctionId: "" }); assert.fail(); } catch (e) { assert.ok((e as HandoffError).reasons.length >= 3); }
});

test("saleProblems counts bytes, not characters", () => {
  assert.deepEqual(saleProblems({ winner: "é".repeat(32), priceLkr: 1, auctionId: "a" }), []); // 64 bytes
  assert.equal(saleProblems({ winner: "é".repeat(33), priceLkr: 1, auctionId: "a" }).length, 1); // 66 bytes
});

test("saleFromAuction: only a CLOSED auction of THIS lot, with a winner and price, on a Brokered lot", () => {
  assert.deepEqual(saleFromAuction(closed(), brokered), { winner: "bidder-key-7", priceLkr: 1450, auctionId: "auction-9" });
  const refused: [Partial<AuctionState>, { lotName: string; stage: string }, RegExp][] = [
    [{ phase: "REVEAL" }, brokered, /not CLOSED/],
    [{ phase: "BIDDING" }, brokered, /not CLOSED/],
    [{ winner: null }, brokered, /no winner/],
    [{ winningPriceLkr: null }, brokered, /no winning price/],
    [{ lotName: "cd".repeat(32) }, brokered, /different lot/],
    [{}, { ...brokered, stage: "Harvested" }, /only follow Brokered/],
    [{}, { ...brokered, stage: "Sold" }, /only follow Brokered/],
    [{ auctionId: `${MANUAL_PREFIX}x` }, brokered, /must not carry the demo-manual label/],
    [{ winningPriceLkr: 0 }, brokered, /positive whole number/],
  ];
  for (const [over, lot, re] of refused) assert.throws(() => saleFromAuction(closed(over), lot), (e: unknown) => e instanceof HandoffError && re.test(e.message), JSON.stringify(over));
});

// ---- the server, with the real validator -------------------------------------------------------------------------

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const NOW = Date.UTC(2026, 11, 3, 12);
const LOT = { region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20), note: "x" };
const mk = async () => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  return { w, addr, pkh: deserializeAddress(addr).pubKeyHash };
};
const utxo = (address: string, lovelace: string, h: string): UTxO => ({ input: { txHash: h.repeat(32).slice(0, 64), outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: lovelace }] } });

async function brokeredWorld(saleVerifier?: TxContext["saleVerifier"]) {
  const ws = await Promise.all([mk(), mk(), mk(), mk(), mk()]);
  const [estate, factory, broker, auctioneer, exporter] = ws;
  const names: RoleName[] = ["estate", "factory", "broker", "auctioneer", "exporter"];
  const reg = Object.fromEntries(names.map((n, i) => [n, [ws[i].pkh]])) as Registry;
  const roleKeys = Object.fromEntries(names.map((n, i) => [n, ws[i].pkh])) as Record<RoleName, string>;
  const script = deriveScript(lotTrackerCode(bp), reg);
  const state = { utxos: ws.flatMap((w, i) => [utxo(w.addr, "5000000", `${i}a`), utxo(w.addr, "9000000000", `${i}b`)]), submitted: [] as string[] };
  const scalus = new OfflineEvaluatorScalus({ fetchUTxOs: async () => { throw new Error("no chain"); } } as any, "preprod", undefined, COST_MODELS);
  const reader: TxReader = {
    addressUtxos: async (a) => state.utxos.filter((u) => u.output.address === a),
    addressUtxosWithAsset: async (a, unit) => state.utxos.filter((u) => u.output.address === a && u.output.amount.some((x) => x.unit === unit)),
    protocolParams: async () => ({ epoch: 1, params: { coinsPerUtxoSize: 4310 }, costModels: COST_MODELS }),
    tip: async () => ({ slot: 1, height: 1 }), txDetail: async () => null,
    submitTx: async (tx) => { state.submitted.push(tx); return resolveTxHash(tx); },
  };
  const ctx: TxContext = {
    policyId: script.policyId, scriptAddress: script.scriptAddress, appliedCode: script.appliedCode, roleKeys, secret: "secret-0123456789", saleVerifier,
    evaluator: { evaluateTx: (tx, extra, chained) => scalus.evaluateTx(tx, [...(extra ?? []), ...state.utxos], chained) },
  };
  const land = (signed: string) => {
    const id = resolveTxHash(signed); const body: any = deserializeTx(signed).body();
    const spent = new Set(Array.from(body.inputs().values() as Iterable<any>).map((i: any) => `${i.transactionId()}#${i.index()}`));
    state.utxos = state.utxos.filter((u) => !spent.has(`${u.input.txHash}#${u.input.outputIndex}`));
    Array.from(body.outputs() as Iterable<any>).forEach((o: any, i: number) => {
      const ma: Map<string, bigint> | undefined = o.amount().multiasset();
      state.utxos.push({ input: { txHash: id, outputIndex: i }, output: { address: o.address().toBech32(), amount: [{ unit: "lovelace", quantity: String(o.amount().coin()) }, ...Array.from((ma ?? new Map()).entries()).map(([unit, q]) => ({ unit: String(unit), quantity: String(q) }))], plutusData: o.datum()?.asInlineData()?.toCbor() } });
    });
  };
  const sign = async (w: typeof estate, p: { unsignedTx: string; token: string }) => {
    await submitSigned(reader, ctx, { unsignedTx: p.unsignedTx, witnessSet: await w.w.signTx(p.unsignedTx, true, false), token: p.token });
    land(state.submitted[state.submitted.length - 1]);
  };
  const m = await prepareMint(reader, ctx, { address: estate.addr, lot: LOT }, NOW);
  await sign(estate, m);
  const f = await prepareAdvance(reader, ctx, { address: factory.addr, lotName: m.lotName, advance: { note: "f" } }, NOW); await sign(factory, f);
  const b = await prepareAdvance(reader, ctx, { address: broker.addr, lotName: m.lotName, advance: { note: "b" } }, NOW); await sign(broker, b);
  return { ctx, reader, state, lotName: m.lotName, auctioneer, exporter, sign, soldDatumOf: () => {
    const nft = state.utxos.find((u) => u.output.address === script.scriptAddress && u.output.amount.some((x) => x.unit === script.policyId + m.lotName))!;
    return decodeLotDatum(nft.output.plutusData!);
  } };
}

const rejects = async (p: Promise<unknown>, status: number, re: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof TxRequestError && e.status === status && re.test(e.message), `expected ${status} ${re}`);
const SALE = { winner: "buyer-7", priceLkr: 1450, auctionId: "round-1" };

test("Sold without a verifier: a typed sale is written with the demo-manual label, and the real validator accepts it", async () => {
  const w = await brokeredWorld();
  const p = await prepareAdvance(w.reader, w.ctx, { address: w.auctioneer.addr, lotName: w.lotName, advance: { note: "n", sale: SALE } }, NOW);
  assert.equal(p.saleSource, "demo-manual");
  assert.ok(p.summary.some((l) => /DEMO-MANUAL/.test(l)));
  assert.ok(p.summary.some((l) => l.includes("demo-manual:round-1")));
  await w.sign(w.auctioneer, p);
  assert.deepEqual(w.soldDatumOf().sale, { winner: "buyer-7", priceLkr: 1450, auctionId: "demo-manual:round-1" });
  assert.equal(w.soldDatumOf().stage, "Sold");
});

test("a client cannot write an unlabelled sale: no verifier means no 'midnight' source, whatever the request says", async () => {
  const w = await brokeredWorld();
  await rejects(prepareAdvance(w.reader, w.ctx, { address: w.auctioneer.addr, lotName: w.lotName, advance: { note: "", sale: SALE, saleSource: "midnight" } }, NOW), 409, /not connected to this server/);
  // an unknown source string falls back to the labelled path, never to an unlabelled one
  const p = await prepareAdvance(w.reader, w.ctx, { address: w.auctioneer.addr, lotName: w.lotName, advance: { note: "", sale: SALE, saleSource: "whatever" as any } }, NOW);
  assert.equal(p.saleSource, "demo-manual");
});

test("Sold needs a sale; a sale is refused at any other step; bad sale data is refused with reasons", async () => {
  const w = await brokeredWorld();
  await rejects(prepareAdvance(w.reader, w.ctx, { address: w.auctioneer.addr, lotName: w.lotName, advance: { note: "" } }, NOW), 400, /needs a sale/);
  await rejects(prepareAdvance(w.reader, w.ctx, { address: w.auctioneer.addr, lotName: w.lotName, advance: { note: "", sale: { ...SALE, priceLkr: 0 } } }, NOW), 422, /positive whole number/);
  await rejects(prepareAdvance(w.reader, w.ctx, { address: w.auctioneer.addr, lotName: w.lotName, advance: { note: "", sale: { ...SALE, winner: "" } } }, NOW), 422, /winner must not be empty/);
  await rejects(prepareAdvance(w.reader, w.ctx, { address: w.auctioneer.addr, lotName: w.lotName, advance: { note: "", sale: { ...SALE, auctionId: "x".repeat(60) } } }, NOW), 422, /64/);
  // only the auctioneer signs Sold
  await rejects(prepareAdvance(w.reader, w.ctx, { address: w.exporter.addr, lotName: w.lotName, advance: { note: "", sale: SALE } }, NOW), 409, /must be signed by the auctioneer/);
});

test("with a verifier: a confirmed sale is written as-is; a refused or unreachable one builds nothing", async () => {
  const seen: unknown[] = [];
  const w = await brokeredWorld(async (sale, lot) => { seen.push([sale, lot]); return sale.winner === "buyer-7" ? { ok: true } : { ok: false, reason: "winner does not match the Midnight ledger" }; });
  const sale = { winner: "buyer-7", priceLkr: 1450, auctionId: "auction-9" };
  const p = await prepareAdvance(w.reader, w.ctx, { address: w.auctioneer.addr, lotName: w.lotName, advance: { note: "", sale, saleSource: "midnight" } }, NOW);
  assert.equal(p.saleSource, "midnight");
  assert.ok(p.summary.some((l) => /Verified against the Midnight ledger/.test(l)));
  assert.deepEqual(seen, [[sale, w.lotName]]);
  await w.sign(w.auctioneer, p);
  assert.deepEqual(w.soldDatumOf().sale, sale, "a verified sale is stored exactly as Midnight reported it (no label)");

  const w2 = await brokeredWorld(async (s) => (s.winner === "buyer-7" ? { ok: true } : { ok: false, reason: "winner does not match the Midnight ledger" }));
  await rejects(prepareAdvance(w2.reader, w2.ctx, { address: w2.auctioneer.addr, lotName: w2.lotName, advance: { note: "", sale: { ...sale, winner: "someone-else" }, saleSource: "midnight" } }, NOW), 409, /does not confirm this sale: winner does not match/);
  const w3 = await brokeredWorld(async () => { throw new Error("midnight node down"); });
  await rejects(prepareAdvance(w3.reader, w3.ctx, { address: w3.auctioneer.addr, lotName: w3.lotName, advance: { note: "", sale, saleSource: "midnight" } }, NOW), 409, /could not be reached/);
  // the verifier is not asked to vouch for malformed data
  let asked = 0;
  const w4 = await brokeredWorld(async () => { asked++; return { ok: true }; });
  await rejects(prepareAdvance(w4.reader, w4.ctx, { address: w4.auctioneer.addr, lotName: w4.lotName, advance: { note: "", sale: { ...sale, priceLkr: -1 }, saleSource: "midnight" } }, NOW), 422, /positive whole number/);
  assert.equal(asked, 0);
});
