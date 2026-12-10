// Schema v2 HTTP layer, offline: the REAL handlers, the REAL builders and the REAL compiled v2 validator (Scalus),
// throwaway wallets signing like CIP-30 (witness set only), and a fake chain derived from the bytes of the
// transactions that were actually submitted. Covers the whole journey through the handlers, every refusal, the
// "payload is stored first" rule, tampered and missing payloads in the read model, and the server configuration.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  MeshWallet, deserializeAddress, resolveTxHash, type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus, deserializeTx } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, type Blueprint, type DerivedScript, type RoleName } from "../../src/lib/cardano/script";
import type { TxReader } from "../../src/lib/cardano/chainTx";
import { ChainConfigError } from "../../src/lib/cardano/chainApi";
import { V1_TARGET, V2_TARGET, loadServerChainConfig, loadSigningMaterial } from "../../src/lib/cardano/serverConfig";
import { createChainApiV2, createHandlersV2, type ServerV2 } from "../../src/lib/cardano/v2/apiV2";
import type { TxContextV2 } from "../../src/lib/cardano/v2/chainTx";
import { formatKg, formatLkr } from "../../src/lib/cardano/v2/chainTx";
import { groupToWire, groupOf, type CheckpointEnvelopeV2, type WireGroup } from "../../src/lib/cardano/v2/envelope";
import { MemoryPayloadStore } from "../../src/lib/cardano/v2/payloadStore";
import type { ChainLotV2 } from "../../src/lib/cardano/v2/lotView";
import type { LotDatumV2 } from "../../src/lib/cardano/v2/types";
import { STAGES, type Stage } from "../../src/lib/types";
import { ALL, midnightSold } from "./v2Fixtures";
import { createMidnightSaleVerifier, type AuctionPublicView } from "../../src/lib/midnight/saleVerifier";
import { adaptSaleVerifier } from "../../src/lib/cardano/v2/saleVerifierV2";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.v2.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const SECRET = "preprodSECRETKEY0123456789";

type W = { w: MeshWallet; addr: string; pkh: string };
const mk = async (): Promise<W> => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  return { w, addr, pkh: deserializeAddress(addr).pubKeyHash };
};
const arr = (x: any): any[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values()));
const hexAddr = (bech: string) => deserializeAddress(bech).pubKeyHash && bech; // handlers accept bech32 too

class CountingStore extends MemoryPayloadStore {
  puts = 0;
  failNext = false;
  async put(env: CheckpointEnvelopeV2) {
    if (this.failNext) { this.failNext = false; throw new Error("disk full"); }
    this.puts++;
    return super.put(env);
  }
}

type World = {
  w: Record<RoleName | "stranger", W>;
  script: DerivedScript;
  store: CountingStore;
  chain: { utxos: UTxO[]; txs: { hash: string; tx: string; blockTime: number }[] };
  reader: TxReader & { overrideCurrentDatum?: (u: UTxO) => UTxO };
  server: ServerV2;
  handlers: ReturnType<typeof createHandlersV2>;
  ctx: TxContextV2;
};

async function world(opts: { saleVerifierV2?: TxContextV2["saleVerifierV2"]; writable?: boolean } = {}): Promise<World> {
  const [estate, factory, broker, auctioneer, exporter, stranger] = await Promise.all([mk(), mk(), mk(), mk(), mk(), mk()]);
  const w = { estate, factory, broker, auctioneer, exporter, stranger };
  const roleKeys = { estate: estate.pkh, factory: factory.pkh, broker: broker.pkh, auctioneer: auctioneer.pkh, exporter: exporter.pkh };
  const script = deriveScript(lotTrackerCode(bp), Object.fromEntries(Object.entries(roleKeys).map(([k, v]) => [k, [v]])) as never);
  let n = 0;
  const utxo = (address: string, lovelace: string): UTxO => ({ input: { txHash: (++n).toString(16).padStart(2, "0").repeat(32).slice(0, 64), outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: lovelace }] } });
  const chain: World["chain"] = { utxos: Object.values(w).flatMap((x) => [utxo(x.addr, "5000000"), utxo(x.addr, "9000000000")]), txs: [] };
  const scalus = new OfflineEvaluatorScalus({ fetchUTxOs: async () => { throw new Error("no chain"); } } as any, "preprod", undefined, COST_MODELS);
  const store = new CountingStore();

  const unitsOf = (o: any): string[] => Array.from(((o.amount().multiasset() ?? new Map()) as Map<string, bigint>).keys());
  const reader: any = {
    addressUtxos: async (a: string) => chain.utxos.filter((u) => u.output.address === a),
    addressUtxosWithAsset: async (a: string, unit: string) => chain.utxos.filter((u) => u.output.address === a && u.output.amount.some((x) => x.unit === unit)).map((u) => (reader.overrideCurrentDatum ? reader.overrideCurrentDatum(u) : u)),
    protocolParams: async () => ({ epoch: 1, params: { coinsPerUtxoSize: 4310 }, costModels: COST_MODELS }),
    tip: async () => ({ slot: 100, height: 1 }),
    txDetail: async (h: string) => (chain.txs.some((t) => t.hash === h) ? { block: "blk", blockHeight: 1, slot: 100, fee: 1n, validContract: true } : null),
    submitTx: async (tx: string) => {
      const hash = resolveTxHash(tx);
      const body: any = deserializeTx(tx).body();
      const spent = new Set(arr(body.inputs()).map((i: any) => `${i.transactionId()}#${i.index()}`));
      chain.utxos = chain.utxos.filter((u) => !spent.has(`${u.input.txHash}#${u.input.outputIndex}`));
      arr(body.outputs()).forEach((o: any, i: number) => {
        const ma: Map<string, bigint> | undefined = o.amount().multiasset();
        chain.utxos.push({ input: { txHash: hash, outputIndex: i }, output: { address: o.address().toBech32(), amount: [{ unit: "lovelace", quantity: String(o.amount().coin()) }, ...Array.from((ma ?? new Map()).entries()).map(([unit, q]) => ({ unit: String(unit), quantity: String(q) }))], plutusData: o.datum()?.asInlineData()?.toCbor() } });
      });
      chain.txs.push({ hash, tx, blockTime: 1_796_000_000 + chain.txs.length * 60 });
      return hash;
    },
    assetTransactions: async (unit: string) => chain.txs
      .filter((t) => arr((deserializeTx(t.tx).body() as any).outputs()).some((o: any) => unitsOf(o).includes(unit)))
      .map((t, i) => ({ txHash: t.hash, blockHeight: i + 1, blockTime: t.blockTime })),
    txUtxos: async (hash: string) => {
      const t = chain.txs.find((x) => x.hash === hash);
      if (!t) return null;
      const body: any = deserializeTx(t.tx).body();
      return {
        inputs: [
          ...arr(body.inputs()).map((i: any) => ({ txHash: String(i.transactionId()), outputIndex: Number(i.index()), address: "", collateral: false })),
          ...arr(body.collateral()).map((i: any) => ({ txHash: String(i.transactionId()), outputIndex: Number(i.index()), address: "", collateral: true })),
        ],
        outputs: arr(body.outputs()).map((o: any, i: number) => ({
          outputIndex: i, address: o.address().toBech32(), collateral: false,
          amount: [{ unit: "lovelace", quantity: String(o.amount().coin()) }, ...Array.from((o.amount().multiasset() ?? new Map()).entries() as Iterable<[string, bigint]>).map(([unit, q]) => ({ unit, quantity: String(q) }))],
          inlineDatum: o.datum()?.asInlineData()?.toCbor() ?? null,
        })),
      };
    },
  };
  const ctx: TxContextV2 = {
    policyId: script.policyId, scriptAddress: script.scriptAddress, appliedCode: script.appliedCode, roleKeys, secret: "test-submit-secret-0123456789", store,
    evaluator: { evaluateTx: (tx, extra, chained) => scalus.evaluateTx(tx, [...(extra ?? []), ...chain.utxos], chained) },
    saleVerifierV2: opts.saleVerifierV2,
  };
  const api = createChainApiV2({ reader, ctx: { policyId: script.policyId, scriptAddress: script.scriptAddress, roleKeys }, store, ttlMs: 0, writable: opts.writable !== false, writeError: opts.writable === false ? "contracts/cardano/plutus.v2.json was not found" : null });
  const server: ServerV2 = { api, secret: SECRET, tx: opts.writable === false ? null : { reader, ctx }, txError: opts.writable === false ? "contracts/cardano/plutus.v2.json was not found" : null };
  return { w, script, store, chain, reader, server, handlers: createHandlersV2(() => server), ctx };
}

const post = (url: string, body: unknown) => new Request(`http://t/api/cardano/v2/${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = (url: string) => new Request(`http://t/api/cardano/v2/${url}`);
const json = async (r: Response) => ({ status: r.status, body: (await r.json()) as any });

/** The wire form of the fixture group for a stage (what a form would send), with the real key hashes unaffected. */
const wireFor = (stage: Stage, d: LotDatumV2): WireGroup => groupToWire(stage, groupOf(d, stage)!);
const fixtureAt: Record<Stage, () => LotDatumV2> = { Harvested: ALL.harvested, Processed: ALL.processed, Brokered: ALL.brokered, Sold: ALL.sold, Exported: ALL.exported };
const ROLE_OF: Record<Stage, RoleName> = { Harvested: "estate", Processed: "factory", Brokered: "broker", Sold: "auctioneer", Exported: "exporter" };

/** Prepare, sign with the role's wallet, submit. Returns the prepared response. */
async function step(W: World, stage: Stage, over: { group?: WireGroup; lotName?: string; lotId?: string } = {}): Promise<any> {
  const wallet = W.w[ROLE_OF[stage]];
  const req = stage === "Harvested"
    ? { kind: "mint", address: wallet.addr, lot: { lotId: over.lotId ?? "LOT-2026-0001", origin: over.group ?? wireFor("Harvested", fixtureAt.Harvested()), eventAt: "2026-11-25T08:30:00.000Z" } }
    : { kind: "advance", address: wallet.addr, lotName: over.lotName, group: over.group ?? wireFor(stage, fixtureAt[stage]()), eventAt: `2026-11-2${5 + STAGES.indexOf(stage)}T09:00:00.000Z` };
  const prep = await json(await W.handlers.prepare(post("tx/prepare", req)));
  assert.equal(prep.status, 200, JSON.stringify(prep.body));
  const witnessSet = await wallet.w.signTx(prep.body.unsignedTx, true, false);
  const sub = await json(await W.handlers.submit(post("tx/submit", { unsignedTx: prep.body.unsignedTx, witnessSet, token: prep.body.token })));
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.txHash, prep.body.txHash);
  return prep.body;
}

async function journey(W: World): Promise<{ lotName: string; prepared: any[] }> {
  const m = await step(W, "Harvested");
  const prepared = [m];
  for (const stage of STAGES.slice(1)) prepared.push(await step(W, stage, { lotName: m.lotName }));
  return { lotName: m.lotName, prepared };
}

let W0: World;
before(async () => { W0 = await world(); });

// ====================================================================== config and the happy path

test("config: schema v2, the five parties, the limits, and the wire fields of every stage's form", async () => {
  const r = await json(await W0.handlers.config());
  assert.equal(r.status, 200);
  assert.equal(r.body.schemaVersion, 2);
  assert.equal(r.body.writable, true);
  assert.equal(r.body.parties.length, 5);
  assert.equal(r.body.limits.maxTextBytes, 96);
  assert.equal(r.body.limits.maxQuantity, "1000000000000000");
  assert.deepEqual(Object.keys(r.body.stages), [...STAGES]);
  const fields = (s: string) => r.body.stages[s].map((f: any) => f.key);
  assert.ok(fields("Harvested").includes("harvestDate") && fields("Harvested").includes("originCountry"));
  assert.ok(fields("Processed").includes("teaGrade"));
  assert.ok(fields("Sold").includes("winningPriceMinorPerKg") && fields("Sold").includes("currency"));
  assert.deepEqual(r.body.stages.Harvested.find((f: any) => f.key === "originCountry"), { key: "originCountry", kind: "constant", constant: "LK" });
  assert.deepEqual(r.body.stages.Harvested.find((f: any) => f.key === "harvestDate"), { key: "harvestDate", kind: "day" });
  assert.ok(!JSON.stringify(r.body).includes(SECRET));
});

test("the whole journey through the HTTP handlers: every payload is stored first, the lot reads back verified", async () => {
  const W = await world();
  const before = W.store.puts;
  const { lotName, prepared } = await journey(W);
  assert.equal(W.store.puts - before, 5, "one public record per checkpoint");

  for (const p of prepared) {
    assert.equal(p.payloadStored, true);
    assert.match(p.digest, /^[0-9a-f]{64}$/);
    assert.ok(p.summary.length >= 3 && p.summary.some((l: string) => l.includes("Public record")));
    // the record is already readable by its digest, as public JSON
    const rec = await json(await W.handlers.payload(p.digest));
    assert.equal(rec.status, 200);
    assert.equal(rec.body.assetId, W.script.policyId + lotName);
  }

  const lot = await json(await W.handlers.lot(lotName));
  assert.equal(lot.status, 200);
  const L = lot.body as ChainLotV2;
  assert.equal(L.stage, "Exported");
  assert.equal(L.chain.historyOk, true, JSON.stringify(L.chain.problems));
  assert.equal(L.chain.payloadsOk, true);
  assert.equal(L.chain.checkpointCount, 5);
  assert.deepEqual(L.history.map((h) => h.stage), [...STAGES]);
  assert.ok(L.history.every((h) => h.payload.status === "verified" && h.envelope !== null));
  assert.deepEqual(L.history.map((h) => h.by), ["estate", "factory", "broker", "auctioneer", "exporter"].map((r) => W.ctx.roleKeys[r as RoleName]));
  assert.deepEqual(L.history.map((h) => h.digest), prepared.map((p) => p.digest));
  // wire form: no bigint crosses the API, quantities are strings, dates are ISO
  assert.equal(L.origin.greenLeafWeightG, "500000");
  assert.match(L.origin.harvestDate as string, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(L.sale!.totalSaleMinor, "13750000");
  assert.equal(L.sale!.source, "demo-manual");
  assert.equal(L.processing!.teaGrade, "BOP");
  assert.equal(L.export!.destinationCountry, "DE");
  assert.equal(L.holderName, "Exporter");

  // the list shows the same lot
  const list = await json(await W.handlers.lots());
  assert.equal(list.status, 200);
  assert.equal(list.body.lots.length, 1);
  assert.deepEqual(list.body.rejected, []);
  assert.equal(list.body.lots[0].lotName, lotName);
});

test("a lot in the middle of its journey: only the groups reached so far are present", async () => {
  const W = await world();
  const m = await step(W, "Harvested");
  await step(W, "Processed", { lotName: m.lotName });
  const L = (await json(await W.handlers.lot(m.lotName))).body as ChainLotV2;
  assert.equal(L.stage, "Processed");
  assert.ok(L.processing && L.brokerage === null && L.sale === null && L.export === null);
  assert.equal(L.history.length, 2);
  assert.equal(L.chain.payloadsOk, true);
});

test("the wallet route says which role an address plays, hex or bech32, and refuses nonsense", async () => {
  const W = await world();
  const ok = await json(await W.handlers.wallet(post("wallet", { address: W.w.factory.addr })));
  assert.deepEqual([ok.status, ok.body.role, ok.body.pkh], [200, "factory", W.w.factory.pkh]);
  const none = await json(await W.handlers.wallet(post("wallet", { address: W.w.stranger.addr })));
  assert.equal(none.body.role, null);
  assert.equal((await json(await W.handlers.wallet(post("wallet", { address: "nope" })))).status, 400);
  void hexAddr;
});

// ====================================================================== refusals, in words

test("prepare refusals: wrong role, bad request shapes, unknown and final lots", async () => {
  const W = await world();
  const m = await step(W, "Harvested");
  const lotName = m.lotName;
  const g = wireFor("Processed", ALL.processed());
  const prep = async (b: unknown) => json(await W.handlers.prepare(post("tx/prepare", b)));
  assert.match((await prep({ kind: "advance", address: W.w.broker.addr, lotName, group: g })).body.error, /must be signed by the factory\. This wallet is the broker/);
  assert.match((await prep({ kind: "advance", address: W.w.stranger.addr, lotName, group: g })).body.error, /not a registered role/);
  assert.match((await prep({ kind: "mint", address: W.w.factory.addr, lot: { lotId: "L", origin: wireFor("Harvested", ALL.harvested()) } })).body.error, /This wallet is the factory\. Only the estate wallet can mint/);
  assert.equal((await prep({ kind: "advance", address: W.w.factory.addr, lotName: "ab".repeat(32), group: g })).status, 409);
  assert.equal((await prep({ kind: "advance", address: W.w.factory.addr, lotName: "not-hex", group: g })).status, 400);
  assert.equal((await prep({ kind: "other" })).status, 400);
  assert.equal((await prep(null)).status, 400);
  assert.equal((await json(await W.handlers.prepare(new Request("http://t/x", { method: "POST", body: "{not json" })))).status, 400);
  assert.match((await prep({ kind: "mint", address: W.w.estate.addr, lot: { origin: wireFor("Harvested", ALL.harvested()) } })).body.error, /lot id/);
  // a final lot
  for (const stage of STAGES.slice(1)) await step(W, stage, { lotName });
  assert.match((await prep({ kind: "advance", address: W.w.exporter.addr, lotName, group: wireFor("Exported", ALL.exported()) })).body.error, /already Exported/);
});

test("wire data is parsed strictly: unknown fields, bad numbers, bad dates, wrong types are refused (422) before anything is built", async () => {
  const W = await world();
  const m = await step(W, "Harvested");
  const base = wireFor("Processed", ALL.processed());
  const bad = async (mut: (w: WireGroup) => unknown, re: RegExp) => {
    const r = await json(await W.handlers.prepare(post("tx/prepare", { kind: "advance", address: W.w.factory.addr, lotName: m.lotName, group: mut({ ...base }) })));
    assert.ok([400, 422].includes(r.status), `${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, re);
  };
  await bad((w) => ({ ...w, extra: "x" }), /unexpected field "extra"/);
  await bad((w) => { delete w.teaGrade; return w; }, /missing field "teaGrade"/);
  await bad((w) => ({ ...w, madeTeaWeightG: "12.5" }), /decimal integer string/);
  await bad((w) => ({ ...w, madeTeaWeightG: 110000 }), /decimal integer string/);
  await bad((w) => ({ ...w, manufacturingDate: "2026-02-30" }), /real calendar date/);
  await bad(() => "a string", /must be an object/);
  await bad(() => [1, 2], /must be an object/);
  await bad(() => null, /must be an object/);
  assert.equal(W.store.puts, 1, "only the mint's record was stored: nothing for the refused requests");
});

test("contract rules come back in words, and a refused checkpoint stores NOTHING", async () => {
  const W = await world();
  const m = await step(W, "Harvested");
  const puts = W.store.puts;
  const g = wireFor("Processed", ALL.processed());
  const prep = async (group: WireGroup, extra: object = {}) => json(await W.handlers.prepare(post("tx/prepare", { kind: "advance", address: W.w.factory.addr, lotName: m.lotName, group, ...extra })));
  const cases: [string, WireGroup, RegExp][] = [
    ["factory receives a different weight", { ...g, receivedGreenLeafWeightG: "499999" }, /exactly the weight the estate declared/],
    ["made tea above accepted leaf", { ...g, rejectedLeafWeightG: "100000", madeTeaWeightG: "400001", dispatchNetWeightG: "400001" }, /cannot exceed the accepted green leaf/],
    ["dispatch differs from made tea", { ...g, dispatchNetWeightG: "109999" }, /dispatched weight must equal the made tea/],
    ["empty grade", { ...g, teaGrade: "" }, /teaGrade/],
    ["leaf received before harvest", { ...g, leafReceivedDate: "2000-01-01" }, /cannot be received before it was harvested/],
    ["text over 96 bytes", { ...g, sellingMark: "x".repeat(97) }, /sellingMark/],
  ];
  for (const [what, group, re] of cases) {
    const r = await prep(group);
    assert.equal(r.status, 422, `${what}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /Could not build the checkpoint|public record is not valid/);
    assert.match(r.body.error, re, what);
  }
  // an invalid envelope field (event time, too many evidence commitments)
  const e1 = await prep(g, { eventAt: "yesterday" });
  assert.equal(e1.status, 422);
  assert.match(e1.body.error, /public record is not valid.*eventAt/);
  const e2 = await prep(g, { evidenceCommitments: Array.from({ length: 17 }, () => ({ kind: "k", digestAlgorithm: "SHA-256", digestHex: "a1".repeat(32) })) });
  assert.match(e2.body.error, /at most 16/);
  assert.equal((await prep(g, { evidenceCommitments: "nope" })).status, 400);
  assert.equal(W.store.puts, puts, "no public record was stored for any refused checkpoint");
});

test("the payload is stored BEFORE the transaction is returned; if storing fails, nothing is handed out to sign", async () => {
  const W = await world();
  W.store.failNext = true;
  const r = await json(await W.handlers.prepare(post("tx/prepare", { kind: "mint", address: W.w.estate.addr, lot: { lotId: "L-1", origin: wireFor("Harvested", ALL.harvested()) } })));
  assert.equal(r.status, 503);
  assert.match(r.body.error, /could not be stored, so nothing was prepared for signing: disk full/);
  assert.ok(!("unsignedTx" in r.body) && !("token" in r.body));
  // and when it works, the record is there before submit is ever called
  const ok = await json(await W.handlers.prepare(post("tx/prepare", { kind: "mint", address: W.w.estate.addr, lot: { lotId: "L-1", origin: wireFor("Harvested", ALL.harvested()) } })));
  assert.equal(ok.status, 200);
  assert.equal((await json(await W.handlers.payload(ok.body.digest))).status, 200);
  assert.equal(W.chain.txs.length, 0, "nothing was submitted");
});

test("Midnight sales: refused without a verifier, checked by one when present; a manual sale needs neither", async () => {
  const mid = wireFor("Sold", midnightSold());
  const lotAtBrokered = async (W: World) => {
    const m = await step(W, "Harvested");
    for (const s of ["Processed", "Brokered"] as const) await step(W, s, { lotName: m.lotName });
    return m.lotName;
  };
  const sale = async (W: World, lotName: string, group: WireGroup) => json(await W.handlers.prepare(post("tx/prepare", { kind: "advance", address: W.w.auctioneer.addr, lotName, group })));

  const none = await world();
  const l0 = await lotAtBrokered(none);
  assert.match((await sale(none, l0, mid)).body.error, /Midnight auction is not connected to this server/);
  assert.equal((await sale(none, l0, wireFor("Sold", ALL.sold()))).status, 200, "a labelled manual sale needs no verifier");

  const asked: unknown[] = [];
  const yes = await world({ saleVerifierV2: async (s, lot) => { asked.push([s.winnerId, lot]); return { ok: true }; } });
  const l1 = await lotAtBrokered(yes);
  const ok = await sale(yes, l1, mid);
  assert.equal(ok.status, 200);
  assert.deepEqual(asked, [["EXP-DEMO-001", l1]]);
  assert.ok(ok.body.summary.some((l: string) => /Midnight sale, verified/.test(l)));

  const no = await world({ saleVerifierV2: async () => ({ ok: false, reason: "winner does not match the Midnight ledger" }) });
  assert.match((await sale(no, await lotAtBrokered(no), mid)).body.error, /Midnight does not confirm this sale: winner does not match/);
  const down = await world({ saleVerifierV2: async () => { throw new Error("node down"); } });
  assert.match((await sale(down, await lotAtBrokered(down), mid)).body.error, /could not be reached to verify the sale/);
  // a demo-manual sale that smuggles a Midnight id is refused by the contract rules
  const sneaky = { ...wireFor("Sold", ALL.sold()), midnightAuctionId: "MN-1" };
  assert.match((await sale(none, l0, sneaky)).body.error, /demo-manual sale must not carry Midnight references/);
});

test("Midnight sales through the REAL verifier adapter: a ledger that agrees lets the sale through; one that disagrees stops it before anything is stored", async () => {
  const AUCTIONEER = "ab".repeat(32), ADDRESS = "cd".repeat(32), WINNER = "ef".repeat(32);
  const lotAtBrokered = async (W: World) => {
    const m = await step(W, "Harvested");
    for (const s of ["Processed", "Brokered"] as const) await step(W, s, { lotName: m.lotName });
    return m.lotName;
  };
  const midnightGroup = { ...wireFor("Sold", midnightSold()), midnightAuctionId: ADDRESS, winnerId: WINNER }; // 125000 cents/kg = 1250 LKR/kg
  const prepare = async (W: World, lotName: string, group: WireGroup) => json(await W.handlers.prepare(post("tx/prepare", { kind: "advance", address: W.w.auctioneer.addr, lotName, group })));
  const ledger = (lotName: string, over: Partial<AuctionPublicView> = {}) => async () => ({ phase: "CLOSED", lotId: lotName, auctioneer: AUCTIONEER, winner: WINNER, winningPrice: 1250n, ...over }) as AuctionPublicView;
  const verifierFor = (read: () => Promise<AuctionPublicView | null>) => adaptSaleVerifier(createMidnightSaleVerifier({ indexer: "x", indexerWS: "y", auctioneerPk: AUCTIONEER }, read));

  // the lot name is only known after the mint, so the verifier reads it from the call
  const W = await world({ saleVerifierV2: async (s, lot) => verifierFor(ledger(lot))(s, lot) });
  const lot = await lotAtBrokered(W);
  const ok = await prepare(W, lot, midnightGroup);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.summary.some((l: string) => /Midnight sale, verified/.test(l)));
  assert.equal((await json(await W.handlers.payload(ok.body.digest))).status, 200, "the record was stored");

  const puts = (X: World) => X.store.puts;
  const wrongPrice = await world({ saleVerifierV2: async (s, l) => verifierFor(ledger(l, { winningPrice: 1300n }))(s, l) });
  const l2 = await lotAtBrokered(wrongPrice);
  const before = puts(wrongPrice);
  const r2 = await prepare(wrongPrice, l2, midnightGroup);
  assert.equal(r2.status, 409);
  assert.match(r2.body.error, /Midnight does not confirm this sale: Price does not match the auction/);
  assert.equal(puts(wrongPrice), before, "nothing was stored for a refused sale");

  const cents = await world({ saleVerifierV2: async (s, l) => verifierFor(ledger(l))(s, l) });
  const l3 = await lotAtBrokered(cents);
  assert.match((await prepare(cents, l3, { ...midnightGroup, winningPriceMinorPerKg: "125050", totalSaleMinor: String((125050n * BigInt(midnightSold().sale!.soldQuantityG) + 500n) / 1000n) })).body.error, /whole number of rupees/);

  const down = await world({ saleVerifierV2: async (s, l) => verifierFor(async () => { throw new Error("indexer down"); })(s, l) });
  assert.match((await prepare(down, await lotAtBrokered(down), midnightGroup)).body.error, /could not be reached to verify the sale/);
});

test("submit is not an open relay: a forged token, the wrong wallet's witness and bad input are refused, and nothing reaches the chain", async () => {
  const W = await world();
  const prep = await json(await W.handlers.prepare(post("tx/prepare", { kind: "mint", address: W.w.estate.addr, lot: { lotId: "L-9", origin: wireFor("Harvested", ALL.harvested()) } })));
  const good = await W.w.estate.w.signTx(prep.body.unsignedTx, true, false);
  const bad = await W.w.stranger.w.signTx(prep.body.unsignedTx, true, false);
  const sub = async (b: object) => json(await W.handlers.submit(post("tx/submit", b)));
  assert.equal((await sub({ unsignedTx: prep.body.unsignedTx, witnessSet: good, token: "00".repeat(32) })).status, 409);
  assert.match((await sub({ unsignedTx: prep.body.unsignedTx, witnessSet: bad, token: prep.body.token })).body.error, /different key/);
  assert.equal((await sub({ unsignedTx: "zz", witnessSet: good, token: prep.body.token })).status, 400);
  assert.equal((await sub({})).status, 400);
  assert.equal(W.chain.txs.length, 0);
  assert.equal((await sub({ unsignedTx: prep.body.unsignedTx, witnessSet: good, token: prep.body.token })).status, 200);
  assert.equal(W.chain.txs.length, 1);
  // status: pending/confirmed
  const st = await json(await W.handlers.status(get(`tx/status/${prep.body.txHash}?ttl=${prep.body.ttlSlot}`), prep.body.txHash));
  assert.deepEqual([st.status, st.body.state], [200, "confirmed"]);
  assert.equal((await json(await W.handlers.status(get("tx/status/xyz"), "xyz"))).status, 400);
});

// ====================================================================== the read model never hides or "fixes"

test("a missing payload makes a checkpoint 'unavailable' (the lot is still shown, historyOk stays true)", async () => {
  const W = await world();
  const { lotName, prepared } = await journey(W);
  // lose the record behind checkpoint 2 (Brokered)
  (W.store as any).m.delete(prepared[2].digest);
  const L = (await json(await W.handlers.lot(lotName))).body as ChainLotV2;
  assert.equal(L.chain.historyOk, true);
  assert.equal(L.chain.payloadsOk, false);
  assert.deepEqual(L.history.map((h) => h.payload.status), ["verified", "verified", "unavailable", "verified", "verified"]);
  assert.equal(L.history[2].envelope, null);
  assert.match(L.history[2].payload.problems[0], /could not be retrieved/);
  // the public record route says 404 for it
  assert.equal((await json(await W.handlers.payload(prepared[2].digest))).status, 404);
});

test("a corrupted payload is a 'mismatch', never shown as verified, and never takes the whole lot down", async () => {
  const W = await world();
  const { lotName, prepared } = await journey(W);
  W.store.corrupt(prepared[1].digest, "{\"tampered\":true}");
  const L = (await json(await W.handlers.lot(lotName))).body as ChainLotV2;
  assert.equal(L.history[1].payload.status, "mismatch");
  assert.match(L.history[1].payload.problems[0], /stored payload is corrupt/);
  assert.equal(L.history[1].envelope, null, "an unverified payload is not passed on");
  assert.equal(L.chain.payloadsOk, false);
  assert.equal(L.chain.historyOk, true);
  // the raw record route reports corruption as 422 rather than serving it
  assert.equal((await json(await W.handlers.payload(prepared[1].digest))).status, 422);
});

test("a valid payload stored under the wrong checkpoint is a mismatch with the reason", async () => {
  const W = await world();
  const { lotName, prepared } = await journey(W);
  const other = await W.store.get(prepared[3].digest);
  // simulate a store that serves the Sold record where the Processed one should be (its key no longer hashes to content)
  const { canonicalize } = await import("../../src/lib/cardano/v2/canonical");
  W.store.corrupt(prepared[1].digest, canonicalize(other));
  const L = (await json(await W.handlers.lot(lotName))).body as ChainLotV2;
  assert.equal(L.history[1].payload.status, "mismatch");
});

test("chain-side problems are reported, not hidden: a current datum that differs from the last checkpoint's", async () => {
  const W = await world();
  const { lotName } = await journey(W);
  const { decodeLotDatumV2, lotDatumV2Cbor } = await import("../../src/lib/cardano/v2/codecs");
  W.reader.overrideCurrentDatum = (u: UTxO) => {
    const d = decodeLotDatumV2(u.output.plutusData!);
    return { ...u, output: { ...u.output, plutusData: lotDatumV2Cbor({ ...d, lotId: "SOMETHING-ELSE" }, { unchecked: true }) } };
  };
  const L = (await json(await W.handlers.lot(lotName))).body as ChainLotV2;
  assert.equal(L.chain.historyOk, false);
  assert.ok(L.chain.problems.some((p) => /differs from the last checkpoint's datum/.test(p)), JSON.stringify(L.chain.problems));
  assert.equal(L.lotId, "SOMETHING-ELSE", "the chain's present state is shown as it is");
});

test("read routes: unknown lot 404, malformed names and digests 400, a v1 datum is refused as unreadable", async () => {
  const W = await world();
  assert.equal((await json(await W.handlers.lot("cd".repeat(32)))).status, 404);
  assert.equal((await json(await W.handlers.lot("xyz"))).status, 400);
  assert.equal((await json(await W.handlers.payload("xyz"))).status, 400);
  assert.equal((await json(await W.handlers.payload("ab".repeat(32)))).status, 404);
  // a v1-shaped datum at the v2 script address cannot be read as a v2 lot: it is listed as rejected, not shown
  const name = "ee".repeat(32);
  W.chain.utxos.push({ input: { txHash: "fe".repeat(32), outputIndex: 0 }, output: { address: W.script.scriptAddress, amount: [{ unit: "lovelace", quantity: "4000000" }, { unit: W.script.policyId + name, quantity: "1" }], plutusData: "d87980" } });
  const list = await json(await W.handlers.lots());
  assert.equal(list.body.lots.length, 0);
  assert.equal(list.body.rejected.length, 1);
  assert.match(list.body.rejected[0].reason, /does not decode as a v2 datum/);
  assert.equal((await json(await W.handlers.lot(name))).status, 422);
});

// ====================================================================== server behaviour

test("a read-only server (no v2 blueprint): reads work, every write explains why it is off", async () => {
  const W = await world({ writable: false });
  const cfg = await json(await W.handlers.config());
  assert.equal(cfg.body.writable, false);
  assert.match(cfg.body.writeError, /plutus\.v2\.json/);
  assert.equal((await json(await W.handlers.lots())).status, 200);
  for (const [h, req] of [[W.handlers.prepare, post("tx/prepare", { kind: "mint" })], [W.handlers.submit, post("tx/submit", {})]] as const) {
    const r = await json(await h(req));
    assert.equal(r.status, 409);
    assert.match(r.body.error, /plutus\.v2\.json/);
  }
  assert.equal((await json(await W.handlers.status(get("tx/status/" + "ab".repeat(32)), "ab".repeat(32)))).status, 409);
});

test("configuration and infrastructure errors: 503 for config, 502 for the provider, redaction, and no echo of unexpected errors", async () => {
  const broken = createHandlersV2(() => { throw new ChainConfigError("BLOCKFROST_PROJECT_ID is not set. Put it in app/.env.local and restart the dev server."); });
  for (const r of [await broken.config(), await broken.lots(), await broken.lot("ab".repeat(32)), await broken.prepare(post("tx/prepare", {}))]) {
    const j = await json(r);
    assert.equal(j.status, 503);
    assert.match(j.body.error, /BLOCKFROST_PROJECT_ID is not set/); // the message names the variable, never its value
  }
  // a Blockfrost failure carrying the key is 502 and redacted; an unexpected error is 500 and not echoed
  class BlockfrostError extends Error { constructor(m: string, readonly status?: number) { super(m); } }
  const W = await world();
  W.reader.protocolParams = async () => { throw new BlockfrostError(`Blockfrost request failed (HTTP 429) key ${SECRET}`, 429); };
  const r1 = await json(await W.handlers.prepare(post("tx/prepare", { kind: "mint", address: W.w.estate.addr, lot: { lotId: "L", origin: wireFor("Harvested", ALL.harvested()) } })));
  assert.equal(r1.status, 502);
  assert.ok(!JSON.stringify(r1.body).includes(SECRET) && /\[redacted\]/.test(r1.body.error));
  W.reader.protocolParams = async () => { throw new Error(`boom ${SECRET}`); };
  const r2 = await json(await W.handlers.prepare(post("tx/prepare", { kind: "mint", address: W.w.estate.addr, lot: { lotId: "L", origin: wireFor("Harvested", ALL.harvested()) } })));
  assert.equal(r2.status, 500);
  assert.ok(!JSON.stringify(r2.body).includes("boom") && !JSON.stringify(r2.body).includes(SECRET));
});

test("the read cache is dropped after a submit, so the list shows your own write at once", async () => {
  const W = await world();
  const cached = createChainApiV2({ reader: W.reader as any, ctx: { policyId: W.script.policyId, scriptAddress: W.script.scriptAddress, roleKeys: W.ctx.roleKeys }, store: W.store, ttlMs: 60_000, writable: true, writeError: null });
  const handlers = createHandlersV2(() => ({ api: cached, secret: SECRET, tx: { reader: W.reader, ctx: W.ctx }, txError: null }));
  assert.equal((await json(await handlers.lots())).body.lots.length, 0); // cached empty list
  const prep = await json(await handlers.prepare(post("tx/prepare", { kind: "mint", address: W.w.estate.addr, lot: { lotId: "L-5", origin: wireFor("Harvested", ALL.harvested()) } })));
  const witnessSet = await W.w.estate.w.signTx(prep.body.unsignedTx, true, false);
  await handlers.submit(post("tx/submit", { unsignedTx: prep.body.unsignedTx, witnessSet, token: prep.body.token }));
  assert.equal((await json(await handlers.lots())).body.lots.length, 1, "not the stale cached list");
});

// ====================================================================== configuration files

test("deployment config: the v2 target loads the v2 manifest and proves the v2 blueprint reproduces it; the targets never mix", () => {
  const repo = path.resolve(__dirname, "../../..");
  const env = { BLOCKFROST_PROJECT_ID: "preprodTESTKEY0000" };
  const v2 = loadServerChainConfig(env, path.join(repo, "app"), V2_TARGET);
  assert.equal(v2.schemaVersion, 2);
  assert.equal(v2.deploymentName, "preprod-v2-dev");
  assert.equal(v2.blueprintFile, "plutus.v2.json");
  const material = loadSigningMaterial(v2); // throws if the blueprint no longer reproduces the manifest
  assert.ok(material.appliedCode.length > 1000);
  const v1 = loadServerChainConfig(env, path.join(repo, "app"), V1_TARGET);
  assert.equal(v1.schemaVersion, 1);
  assert.equal(v1.blueprintFile, "plutus.json");
  assert.notEqual(v1.policyId, v2.policyId);
  assert.deepEqual(v1.roles, v2.roles, "the same dev keys, a different script");
  // a manifest of the other schema is refused with a clear message
  assert.throws(() => loadServerChainConfig({ ...env, TEATRAIL_DEPLOYMENT: "preprod-v2-dev" }, path.join(repo, "app"), V1_TARGET), /is schema v2, but this server part needs schema v1/);
  assert.throws(() => loadServerChainConfig({ ...env, TEATRAIL_DEPLOYMENT_V2: "preprod-dev" }, path.join(repo, "app"), V2_TARGET), /is schema v1, but this server part needs schema v2/);
  assert.throws(() => loadServerChainConfig({ ...env, TEATRAIL_DEPLOYMENT_V2: "../x" }, path.join(repo, "app"), V2_TARGET), /plain deployment name/);
  // a tampered blueprint is caught
  const tampered = { ...v2, fingerprints: { ...v2.fingerprints, appliedScriptSha256: "00".repeat(32) } };
  assert.throws(() => loadSigningMaterial(tampered), /applied script differs/);
});

test("display helpers: grams and cents", () => {
  assert.equal(formatKg(110_000n), "110 kg");
  assert.equal(formatKg(500n), "0.5 kg");
  assert.equal(formatLkr(13_750_000n), "137,500.00");
  assert.equal(formatLkr(125_000n), "1,250.00");
  assert.equal(formatLkr(5n), "0.05");
  assert.equal(formatLkr(0n), "0.00");
});

test("v2 server files hold no keys, and the route files are one-line wrappers over the tested handlers", () => {
  const dir = path.resolve(__dirname, "../../src");
  const strip = (f: string) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\/\/.*$/gm, "");
  for (const f of ["lib/cardano/v2/chainTx.ts", "lib/cardano/v2/apiV2.ts", "lib/cardano/v2/serverV2.ts", "lib/cardano/v2/lotView.ts", "lib/cardano/v2/payloadStoreFile.ts"])
    assert.ok(!/mnemonic|MeshWallet|loadMnemonic|privateKey|\.secrets|dev-wallets|signTx/i.test(strip(f)), `${f} must not touch keys`);
  const routes = fs.readdirSync(path.join(dir, "app/api/cardano/v2"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name === "route.ts");
  assert.equal(routes.length, 8);
  for (const r of routes) {
    const src = strip(path.relative(dir, path.join(r.parentPath ?? (r as any).path, r.name)));
    assert.ok(/handlersV2\./.test(src) && src.split("\n").filter((l) => l.trim()).length <= 9, `${r.parentPath} should only call a handler`);
  }
  void os; void hexAddr;
});

test("a history that breaks the contract's rules is reported with the reason (even though a real chain would never contain it)", async () => {
  const W = await world();
  const { lotName } = await journey(W);
  const { decodeLotDatumV2, lotDatumV2Cbor } = await import("../../src/lib/cardano/v2/codecs");
  // pretend checkpoint 2 (Brokered) wrote a datum whose received weight differs from what was dispatched
  const rd = W.reader as any;
  const original = rd.txUtxos;
  const target = W.chain.txs[2].hash;
  rd.txUtxos = async (hash: string) => {
    const r = await original(hash);
    if (!r || hash !== target) return r;
    return {
      ...r,
      outputs: r.outputs.map((o: any) => {
        if (!o.inlineDatum) return o;
        const d = decodeLotDatumV2(o.inlineDatum);
        if (!d.brokerage) return o;
        return { ...o, inlineDatum: lotDatumV2Cbor({ ...d, brokerage: { ...d.brokerage, receivedWeightG: 109_000n, auctionQuantityG: 109_000n } }, { unchecked: true }) };
      }),
    };
  };
  const L = (await json(await W.handlers.lot(lotName))).body as ChainLotV2;
  assert.equal(L.chain.historyOk, false);
  assert.ok(L.chain.problems.some((p) => /checkpoint 2: Processed -> Brokered breaks the rules.*exactly the weight that was dispatched/.test(p)), JSON.stringify(L.chain.problems));
  assert.equal(L.history[2].payload.status, "mismatch", "the stored record no longer matches the chain's datum either");
});

test("a mint whose seed does not derive the lot name is reported", async () => {
  const W = await world();
  const { lotName } = await journey(W);
  const rd = W.reader as any;
  const original = rd.txUtxos;
  const mintTx = W.chain.txs[0].hash;
  rd.txUtxos = async (hash: string) => {
    const r = await original(hash);
    if (!r || hash !== mintTx) return r;
    return { ...r, inputs: r.inputs.map((i: any) => (i.collateral ? i : { ...i, outputIndex: i.outputIndex + 7 })) };
  };
  const L = (await json(await W.handlers.lot(lotName))).body as ChainLotV2;
  assert.equal(L.chain.historyOk, false);
  assert.ok(L.chain.problems.some((p) => /no input of the minting transaction derives this lot name/.test(p)), JSON.stringify(L.chain.problems));
});
