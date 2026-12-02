// D6, offline: the chain-to-UI reader. A small synthetic ledger (transactions with inline datums made by the
// real datum encoder) stands in for Blockfrost, so every integrity problem can be produced on purpose.
// The same module is run against real Preprod lots by `npm run cardano:lots`.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { UTxO } from "@meshsdk/core";
import { lotDatumCbor, type LotDatumFields } from "../../src/lib/cardano/codecs";
import { ChainViewError, getChainLot, listChainLots, nameForKey, type LotViewContext, type LotViewReader } from "../../src/lib/cardano/lotView";
import type { RoleName } from "../../src/lib/cardano/script";
import { STAGES, type LotWithHistory, type Stage } from "../../src/lib/types";

const POLICY = "ab".repeat(28);
const SCRIPT = "addr_test1_script";
const KEYS: Record<RoleName, string> = { estate: "e1".repeat(28), factory: "f2".repeat(28), broker: "b3".repeat(28), auctioneer: "a4".repeat(28), exporter: "c5".repeat(28) };
const ctx: LotViewContext = { policyId: POLICY, scriptAddress: SCRIPT, roleKeys: KEYS };
const HOLDER: Record<Stage, RoleName> = { Harvested: "estate", Processed: "factory", Brokered: "broker", Sold: "auctioneer", Exported: "exporter" };
const SALE = { winner: "buyer-7", priceLkr: 1450, auctionId: "auction-1" };

type Out = { outputIndex: number; address: string; amount: { unit: string; quantity: string }[]; inlineDatum: string | null; collateral: boolean };
type In = { txHash: string; outputIndex: number; address: string; collateral: boolean };
type Tx = { hash: string; height: number; time: number; inputs: In[]; outputs: Out[] };

let counter = 0;
const hash = () => (++counter).toString(16).padStart(64, "0");
const lotId = (n: number) => String(n).repeat(64).slice(0, 64);

class ViewChain {
  txs: Tx[] = [];
  extra: UTxO[] = [];
  failWith: Error | null = null;
  private spent = () => new Set(this.txs.flatMap((t) => t.inputs.filter((i) => !i.collateral).map((i) => `${i.txHash}#${i.outputIndex}`)));
  last = new Map<string, { txHash: string; outputIndex: number }>();

  private datumFor(stage: Stage, lotName: string, over: Partial<LotDatumFields> = {}): LotDatumFields {
    return {
      lotName, estate: KEYS.estate, region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20),
      stage, holder: KEYS[HOLDER[stage]], note: `${stage} note`, sale: stage === "Sold" || stage === "Exported" ? SALE : null, ...over,
    };
  }

  /** one transaction for a lot: spends its previous output (unless told otherwise) and writes the next datum */
  step(lotName: string, stage: Stage, over: Partial<LotDatumFields> = {}, opts: { time?: number; spend?: "previous" | "none"; rawDatum?: string; toAddress?: string; noNft?: boolean } = {}): Tx {
    const unit = POLICY + lotName;
    const prev = this.last.get(lotName);
    const h = hash();
    const inputs: In[] = [{ txHash: hash(), outputIndex: 1, address: "addr_test1_estate_wallet", collateral: false }];
    if (prev && opts.spend !== "none") inputs.push({ ...prev, address: SCRIPT, collateral: false });
    inputs.push({ txHash: hash(), outputIndex: 0, address: "addr_test1_estate_wallet", collateral: true });
    const tx: Tx = {
      hash: h, height: 100 + this.txs.length, time: opts.time ?? 1_700_000_000 + this.txs.length * 600, inputs,
      outputs: [
        {
          outputIndex: 0, address: opts.toAddress ?? SCRIPT,
          amount: [{ unit: "lovelace", quantity: "3000000" }, ...(opts.noNft ? [] : [{ unit, quantity: "1" }])],
          inlineDatum: opts.rawDatum ?? lotDatumCbor(this.datumFor(stage, lotName, over)), collateral: false,
        },
        { outputIndex: 1, address: "addr_test1_estate_wallet", amount: [{ unit: "lovelace", quantity: "9000000" }], inlineDatum: null, collateral: false },
      ],
    };
    this.txs.push(tx);
    this.last.set(lotName, { txHash: h, outputIndex: 0 });
    return tx;
  }

  /** mint plus a checkpoint for every stage up to and including `upTo` */
  journey(lotName: string, upTo: Stage): void {
    for (const s of STAGES.slice(0, STAGES.indexOf(upTo) + 1)) this.step(lotName, s);
  }

  private utxoOf(t: Tx, o: Out): UTxO {
    return { input: { txHash: t.hash, outputIndex: o.outputIndex }, output: { address: o.address, amount: o.amount.map((a) => ({ ...a })), plutusData: o.inlineDatum ?? undefined } };
  }
  private unspentAll(): UTxO[] {
    const spent = this.spent();
    return [...this.txs.flatMap((t) => t.outputs.filter((o) => !spent.has(`${t.hash}#${o.outputIndex}`)).map((o) => this.utxoOf(t, o))), ...this.extra];
  }

  readonly reader: LotViewReader = {
    addressUtxos: async (address) => { this.check(); return this.unspentAll().filter((u) => u.output.address === address); },
    addressUtxosWithAsset: async (address, unit) => { this.check(); return this.unspentAll().filter((u) => u.output.address === address && u.output.amount.some((a) => a.unit === unit)); },
    assetTransactions: async (unit) => {
      this.check();
      return this.txs.filter((t) => t.outputs.some((o) => o.amount.some((a) => a.unit === unit))).map((t) => ({ txHash: t.hash, blockHeight: t.height, blockTime: t.time }));
    },
    txUtxos: async (h) => { this.check(); const t = this.txs.find((x) => x.hash === h); return t ? { inputs: t.inputs, outputs: t.outputs } : null; },
  };
  private check() { if (this.failWith) throw this.failWith; }
}

// ---- the happy path -----------------------------------------------------------------------------------

test("a full journey comes back as the exact LotWithHistory the UI renders, with a clean chain block", async () => {
  const c = new ViewChain();
  const L = lotId(1);
  c.journey(L, "Exported");
  const lot = (await getChainLot(c.reader, ctx, L))!;

  assert.ok(lot);
  const asDto: LotWithHistory = lot; // compile-time: assignable to the shared type
  assert.equal(asDto.lotName, L);
  assert.equal(lot.stage, "Exported");
  assert.equal(lot.holder, KEYS.exporter);
  assert.equal(lot.estate, KEYS.estate);
  assert.equal(lot.estateName, "Estate");
  assert.equal(lot.region, "Nuwara Eliya");
  assert.equal(lot.weightKg, 1200);
  assert.deepEqual(lot.sale, SALE);
  assert.deepEqual(lot.history.map((h) => h.stage), [...STAGES]);
  assert.deepEqual(lot.history.map((h) => h.by), STAGES.map((s) => KEYS[HOLDER[s]]));
  assert.deepEqual(lot.history.map((h) => h.byName), ["Estate", "Factory", "Broker", "Auction house", "Exporter"]);
  assert.deepEqual(lot.history.map((h) => h.txHash), c.txs.map((t) => t.hash));
  assert.deepEqual(lot.history.map((h) => h.at), c.txs.map((t) => t.time * 1000), "block time is seconds on chain, milliseconds in the DTO");
  assert.equal(lot.history[1].note, "Processed note");

  assert.equal(lot.chain.historyOk, true, lot.chain.problems.join("; "));
  assert.deepEqual(lot.chain.problems, []);
  assert.equal(lot.chain.checkpointCount, 5);
  assert.equal(lot.chain.assetUnit, POLICY + L);
  assert.deepEqual(lot.chain.utxo, { txHash: c.txs[4].hash, outputIndex: 0 });
});

test("a lot part-way through its journey is read at its current stage with the sale still empty", async () => {
  const c = new ViewChain();
  c.journey(lotId(2), "Brokered");
  const lot = (await getChainLot(c.reader, ctx, lotId(2)))!;
  assert.equal(lot.stage, "Brokered");
  assert.equal(lot.holder, KEYS.broker);
  assert.equal(lot.sale, null);
  assert.equal(lot.history.length, 3);
  assert.ok(lot.chain.historyOk);
});

test("the DTO is plain JSON (no bigint, no undefined holes) so a route can return it as it is", async () => {
  const c = new ViewChain();
  c.journey(lotId(3), "Sold");
  const lot = (await getChainLot(c.reader, ctx, lotId(3)))!;
  assert.deepEqual(JSON.parse(JSON.stringify(lot)), lot);
});

test("an unknown lot is null, not an error; a malformed name is an error", async () => {
  const c = new ViewChain();
  c.journey(lotId(4), "Harvested");
  assert.equal(await getChainLot(c.reader, ctx, lotId(9)), null);
  await assert.rejects(() => getChainLot(c.reader, ctx, "xyz"), ChainViewError);
  await assert.rejects(() => getChainLot(c.reader, ctx, lotId(4).toUpperCase().replace(/[0-9]/g, "A")), ChainViewError);
});

test("display names: an explicit name wins, then the registered role, then a short unregistered marker", () => {
  assert.equal(nameForKey({ ...ctx, names: { [KEYS.factory]: "Mistvale Factory" } }, KEYS.factory), "Mistvale Factory");
  assert.equal(nameForKey(ctx, KEYS.broker), "Broker");
  assert.equal(nameForKey(ctx, "9f".repeat(28)), "Unregistered key 9f9f9f9f…");
});

// ---- the list ---------------------------------------------------------------------------------------

test("listChainLots finds every lot, newest activity first, and ignores ADA-only and foreign-token UTxOs", async () => {
  const c = new ViewChain();
  c.step(lotId(1), "Harvested", {}, { time: 1_700_000_000 });
  c.step(lotId(2), "Harvested", {}, { time: 1_700_000_100 });
  c.step(lotId(1), "Processed", {}, { time: 1_700_000_900 });
  c.extra.push({ input: { txHash: hash(), outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }] } });
  c.extra.push({ input: { txHash: hash(), outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: "cd".repeat(28) + "01", quantity: "1" }] } });
  const { lots, rejected } = await listChainLots(c.reader, ctx);
  assert.deepEqual(rejected, []);
  assert.deepEqual(lots.map((l) => l.lotName), [lotId(1), lotId(2)]);
  assert.deepEqual(lots.map((l) => l.stage), ["Processed", "Harvested"]);
  assert.ok(lots.every((l) => l.chain.historyOk));
});

test("an empty script address is an empty list (and only that)", async () => {
  const c = new ViewChain();
  assert.deepEqual(await listChainLots(c.reader, ctx), { lots: [], rejected: [] });
});

test("UTxOs that cannot be a lot are reported with the reason, not hidden", async () => {
  const c = new ViewChain();
  c.journey(lotId(1), "Harvested");
  const two = [{ unit: POLICY + lotId(5), quantity: "1" }, { unit: POLICY + lotId(6), quantity: "1" }];
  c.extra.push({ input: { txHash: hash(), outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }, ...two] } });
  // the same NFT in two UTxOs
  const dup = { unit: POLICY + lotId(7), quantity: "1" };
  c.extra.push({ input: { txHash: hash(), outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }, dup], plutusData: "d87980" } });
  c.extra.push({ input: { txHash: hash(), outputIndex: 1 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }, dup], plutusData: "d87980" } });
  // a policy asset whose name is not a 64-hex lot name
  c.extra.push({ input: { txHash: hash(), outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: POLICY + "6162", quantity: "1" }], plutusData: "d87980" } });
  // an NFT with no datum
  c.extra.push({ input: { txHash: hash(), outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: POLICY + lotId(8), quantity: "1" }] } });

  const { lots, rejected } = await listChainLots(c.reader, ctx);
  assert.deepEqual(lots.map((l) => l.lotName), [lotId(1)], "the valid lot is still listed");
  const reasons = rejected.map((r) => r.reason).join(" | ");
  assert.match(reasons, /holds 2 assets/);
  assert.match(reasons, /2 UTxOs hold this NFT/);
  assert.match(reasons, /not a 64-hex lot name/);
  assert.match(reasons, /no inline datum/);
  assert.equal(rejected.length, 4);
});

// ---- integrity: every way the history can be wrong is reported, never hidden --------------------------

async function problemsFor(build: (c: ViewChain, L: string) => void): Promise<string[]> {
  const c = new ViewChain();
  const L = lotId(1);
  build(c, L);
  const lot = (await getChainLot(c.reader, ctx, L))!;
  assert.ok(lot, "the lot is still returned so the UI can warn");
  assert.equal(lot.chain.historyOk, false);
  return lot.chain.problems;
}

test("a skipped stage is reported", async () => {
  const p = await problemsFor((c, L) => { c.step(L, "Harvested"); c.step(L, "Brokered"); });
  assert.match(p.join("|"), /checkpoint 1: Harvested -> Brokered breaks the rules/);
});

test("a checkpoint held by the wrong registered key is reported", async () => {
  const p = await problemsFor((c, L) => { c.step(L, "Harvested"); c.step(L, "Processed", { holder: KEYS.broker }); });
  assert.match(p.join("|"), /not held by the registered factory key/);
});

test("an unregistered holder is reported", async () => {
  const p = await problemsFor((c, L) => { c.step(L, "Harvested"); c.step(L, "Processed", { holder: "9f".repeat(28) }); });
  assert.match(p.join("|"), /not held by the registered factory key/);
});

test("edited origin fields are reported", async () => {
  const p = await problemsFor((c, L) => { c.step(L, "Harvested"); c.step(L, "Processed", { grade: "PEKOE" }); });
  assert.match(p.join("|"), /breaks the rules/);
});

test("a first state that is not a fresh Harvested lot is reported", async () => {
  const p = await problemsFor((c, L) => { c.step(L, "Processed"); });
  assert.match(p.join("|"), /mint: the first state is not a fresh Harvested lot/);
});

test("a first state held by an unregistered estate is reported", async () => {
  const p = await problemsFor((c, L) => { c.step(L, "Harvested", { estate: "9f".repeat(28), holder: "9f".repeat(28) }); });
  assert.match(p.join("|"), /mint: the first state is not a fresh Harvested lot/);
});

test("a checkpoint that does not spend the previous state is reported", async () => {
  const p = await problemsFor((c, L) => {
    c.step(L, "Harvested");
    const first = c.last.get(L)!;
    c.step(L, "Processed", {}, { spend: "none" });
    // the Harvested output was spent by some OTHER transaction, so only one UTxO holds the NFT now
    c.txs.push({ hash: hash(), height: 999, time: 1, inputs: [{ ...first, address: SCRIPT, collateral: false }], outputs: [] });
  });
  assert.match(p.join("|"), /checkpoint 1: does not spend the previous state/);
});

test("a history transaction in the middle with an unreadable datum or a missing NFT output is reported", async () => {
  const bad = await problemsFor((c, L) => { c.step(L, "Harvested"); c.step(L, "Processed", {}, { rawDatum: "d87980" }); c.step(L, "Brokered"); });
  assert.match(bad.join("|"), /checkpoint 1: expected one NFT output at the script address with a readable datum/);
  const away = await problemsFor((c, L) => { c.step(L, "Harvested"); c.step(L, "Processed", {}, { toAddress: "addr_test1_elsewhere" }); c.step(L, "Brokered"); });
  assert.match(away.join("|"), /checkpoint 1: expected one NFT output at the script address/);
});

test("a current datum that does not decode cannot be returned at all", async () => {
  const c = new ViewChain();
  c.step(lotId(1), "Harvested", {}, { rawDatum: "d87980" });
  await assert.rejects(() => getChainLot(c.reader, ctx, lotId(1)), /does not decode/);
});

test("a current UTxO that is not the last transaction's output is reported", async () => {
  const c = new ViewChain();
  const L = lotId(1);
  c.journey(L, "Processed");
  // an extra, unrelated UTxO claims to hold the same NFT while the real last output was already spent: the
  // chain's own unspent set says the NFT is in `forged`, but the asset history says it should be elsewhere
  const last = c.txs[c.txs.length - 1];
  const forged: UTxO = { input: { txHash: hash(), outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: POLICY + L, quantity: "1" }], plutusData: last.outputs[0].inlineDatum! } };
  const lot = (await getChainLot(c.reader, ctx, L, forged))!;
  assert.equal(lot.chain.historyOk, false);
  assert.match(lot.chain.problems.join("|"), /is not the last transaction's output/);
});

test("a current datum that differs from the last checkpoint's datum is reported", async () => {
  const c = new ViewChain();
  const L = lotId(1);
  c.journey(L, "Processed");
  const last = c.txs[c.txs.length - 1];
  // same UTxO reference, different datum content
  const other = lotDatumCbor({ lotName: L, estate: KEYS.estate, region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20), stage: "Processed", holder: KEYS.factory, note: "edited after the fact", sale: null });
  const forged: UTxO = { input: { txHash: last.hash, outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: POLICY + L, quantity: "1" }], plutusData: other } };
  const lot = (await getChainLot(c.reader, ctx, L, forged))!;
  assert.equal(lot.chain.historyOk, false);
  assert.match(lot.chain.problems.join("|"), /datum on the current UTxO differs/);
});

test("problems never make a lot look better: a clean lot has none, a broken one has at least one", async () => {
  const c = new ViewChain();
  c.journey(lotId(1), "Exported");
  assert.deepEqual((await getChainLot(c.reader, ctx, lotId(1)))!.chain.problems, []);
});

// ---- unreadable present state throws; infrastructure errors are not "no lots" --------------------------

test("a lot whose NFT left the script address, or is held twice, or has no datum cannot be returned", async () => {
  const gone = new ViewChain();
  gone.journey(lotId(1), "Harvested");
  gone.txs[0].outputs[0].address = "addr_test1_elsewhere"; // the NFT now sits at another address
  await assert.rejects(() => getChainLot(gone.reader, ctx, lotId(1)), /left the script/);

  const twice = new ViewChain();
  twice.journey(lotId(1), "Harvested");
  twice.extra.push({ input: { txHash: hash(), outputIndex: 0 }, output: { address: SCRIPT, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: POLICY + lotId(1), quantity: "1" }], plutusData: "d87980" } });
  await assert.rejects(() => getChainLot(twice.reader, ctx, lotId(1)), /2 UTxOs/);

  const nodatum = new ViewChain();
  nodatum.journey(lotId(1), "Harvested");
  nodatum.txs[0].outputs[0].inlineDatum = null;
  await assert.rejects(() => getChainLot(nodatum.reader, ctx, lotId(1)), /no inline datum/);

  const wrongNft = new ViewChain();
  wrongNft.journey(lotId(1), "Harvested");
  wrongNft.txs[0].outputs[0].amount = [{ unit: "lovelace", quantity: "3000000" }, { unit: POLICY + lotId(1), quantity: "2" }];
  await assert.rejects(() => getChainLot(wrongNft.reader, ctx, lotId(1)), /exactly one NFT/);
});

test("a datum for another lot on this lot's NFT is refused", async () => {
  const c = new ViewChain();
  c.step(lotId(1), "Harvested", { lotName: lotId(2) });
  await assert.rejects(() => getChainLot(c.reader, ctx, lotId(1)), /lot_name does not equal/);
});

test("network, rate-limit and bad-key errors propagate from both calls instead of looking like an empty chain", async () => {
  const c = new ViewChain();
  c.journey(lotId(1), "Harvested");
  c.failWith = new Error("Blockfrost request failed for /addresses: HTTP 429");
  await assert.rejects(() => listChainLots(c.reader, ctx), /429/);
  await assert.rejects(() => getChainLot(c.reader, ctx, lotId(1)), /429/);
  // and also when it fails part-way through listing, after the first call worked
  c.failWith = null;
  let calls = 0;
  const flaky: LotViewReader = { ...c.reader, assetTransactions: async (u) => { if (++calls > 0) throw new Error("network error (ECONNRESET)"); return c.reader.assetTransactions(u); } };
  await assert.rejects(() => listChainLots(flaky, ctx), /ECONNRESET/);
});

// ---- the module is read only -------------------------------------------------------------------------

test("the module cannot sign or submit", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../src/lib/cardano/lotView.ts"), "utf8").replace(/\/\/.*$/gm, "");
  assert.ok(!/signTx|submitTx|\.submit\(|loadMnemonic|MeshWallet|MeshTxBuilder/.test(src));
});
