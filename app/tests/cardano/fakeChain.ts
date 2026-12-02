// A tiny ledger for offline end-to-end tests. It knows nothing about scripts: it only applies the
// BYTES of transactions that were really built and really signed (spend inputs, create outputs, track
// mints) and answers the same questions the strict Blockfrost client answers. The real validator is run
// by the tests' evaluator (Scalus), so what is faked is the network, never the rules.
import { resolveTxHash, type UTxO } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import type { LotReader } from "../../scripts/cardano/mintVerify";

const arr = (x: any): any[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values()));
type Out = { address: string; amount: { unit: string; quantity: string }[]; datum?: string };
type Tx = { hash: string; height: number; slot: number; inputs: string[]; collateral: string[]; outputs: string[]; mint: Map<string, bigint> };

export class RejectedByNode extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export class FakeChain {
  slot = 100;
  height = 10;
  /** when false, submitted transactions wait in the mempool until mine() is called */
  autoMine = true;
  /** simulate a node that answers 5xx (result unknown) */
  failNextSubmit: "unknown" | "reject" | null = null;
  submitCount = 0;
  readonly all = new Map<string, Out>();
  readonly unspent = new Set<string>();
  readonly txs: Tx[] = [];
  private mempool: { hash: string; hex: string }[] = [];

  addUtxo(address: string, lovelace: string, txHash: string, outputIndex = 0, extra: { unit: string; quantity: string }[] = []): UTxO {
    const k = `${txHash}#${outputIndex}`;
    this.all.set(k, { address, amount: [{ unit: "lovelace", quantity: lovelace }, ...extra] });
    this.unspent.add(k);
    return this.toUtxo(k);
  }

  private toUtxo(k: string): UTxO {
    const o = this.all.get(k)!;
    const [txHash, i] = k.split("#");
    return { input: { txHash, outputIndex: Number(i) }, output: { address: o.address, amount: o.amount.map((a) => ({ ...a })), plutusData: o.datum } };
  }

  /** every unspent UTxO, for the offline evaluator */
  unspentUtxos(): UTxO[] { return [...this.unspent].map((k) => this.toUtxo(k)); }

  // ---- node behaviour -----------------------------------------------------------------------
  async submit(hex: string): Promise<string> {
    this.submitCount++;
    const hash = resolveTxHash(hex);
    if (this.failNextSubmit === "unknown") { this.failNextSubmit = null; throw new Error("network error (connection reset)"); }
    if (this.failNextSubmit === "reject") { this.failNextSubmit = null; throw new RejectedByNode("Transaction rejected (HTTP 400): BadInputsUTxO"); }
    if (this.txs.some((t) => t.hash === hash) || this.mempool.some((m) => m.hash === hash)) return hash; // idempotent
    const body: any = deserializeTx(hex).body();
    for (const i of arr(body.inputs())) {
      const k = `${i.transactionId()}#${i.index()}`;
      if (!this.unspent.has(k)) throw new RejectedByNode(`Transaction rejected (HTTP 400): BadInputsUTxO ${k}`);
    }
    this.mempool.push({ hash, hex });
    if (this.autoMine) this.mine();
    return hash;
  }

  /** puts everything waiting in the mempool into one block */
  mine() {
    this.height++;
    this.slot += 20;
    for (const { hash, hex } of this.mempool.splice(0)) this.apply(hash, hex);
  }

  /** apply a transaction directly (used to set up history, e.g. the mint) */
  apply(hash: string, hex: string) {
    const body: any = deserializeTx(hex).body();
    const inputs = arr(body.inputs()).map((i) => `${i.transactionId()}#${i.index()}`);
    const collateral = arr(body.collateral()).map((i) => `${i.transactionId()}#${i.index()}`);
    for (const k of inputs) this.unspent.delete(k);
    const outputs: string[] = [];
    arr(body.outputs()).forEach((o: any, idx: number) => {
      const k = `${hash}#${idx}`;
      const ma: Map<string, bigint> | undefined = o.amount().multiasset();
      this.all.set(k, {
        address: o.address().toBech32(),
        amount: [{ unit: "lovelace", quantity: String(o.amount().coin()) }, ...(ma ? Array.from(ma.entries()).map(([unit, q]) => ({ unit, quantity: String(q) })) : [])],
        datum: o.datum()?.asInlineData?.()?.toCbor(),
      });
      this.unspent.add(k);
      outputs.push(k);
    });
    const mint = new Map<string, bigint>(body.mint ? Array.from(((body.mint() as Map<string, bigint>) ?? new Map()).entries()) : []);
    this.txs.push({ hash, height: this.height, slot: this.slot, inputs, collateral, outputs, mint });
  }

  // ---- the strict reader the scripts use ------------------------------------------------------
  readonly reader = {
    tip: async () => ({ slot: this.slot, height: this.height }),
    addressUtxos: async (address: string): Promise<UTxO[]> => [...this.unspent].filter((k) => this.all.get(k)!.address === address).map((k) => this.toUtxo(k)),
    addressUtxosWithAsset: async (address: string, unit: string): Promise<UTxO[]> =>
      [...this.unspent].filter((k) => this.all.get(k)!.address === address && this.all.get(k)!.amount.some((a) => a.unit === unit)).map((k) => this.toUtxo(k)),
    txDetail: async (hash: string) => {
      const t = this.txs.find((x) => x.hash === hash);
      return t ? { block: `blk${t.height}`, blockHeight: t.height, slot: t.slot, fee: 1n, validContract: true } : null;
    },
    txUtxos: async (hash: string) => {
      const t = this.txs.find((x) => x.hash === hash);
      if (!t) return null;
      const ref = (k: string) => ({ txHash: k.split("#")[0], outputIndex: Number(k.split("#")[1]) });
      return {
        inputs: [
          ...t.inputs.map((k) => ({ ...ref(k), address: this.all.get(k)!.address, collateral: false })),
          ...t.collateral.map((k) => ({ ...ref(k), address: this.all.get(k)!.address, collateral: true })),
        ],
        outputs: t.outputs.map((k) => ({ outputIndex: ref(k).outputIndex, address: this.all.get(k)!.address, amount: this.all.get(k)!.amount, inlineDatum: this.all.get(k)!.datum ?? null, collateral: false })),
      };
    },
    assetInfo: async (unit: string) => {
      const minters = this.txs.filter((t) => t.mint.has(unit));
      if (!minters.length) return null;
      return { unit, policyId: unit.slice(0, 56), quantity: minters.reduce((s, t) => s + (t.mint.get(unit) ?? 0n), 0n), mintOrBurnCount: minters.length, initialMintTxHash: minters[0].hash };
    },
    assetTransactions: async (unit: string) =>
      this.txs.filter((t) => t.mint.has(unit) || t.outputs.some((k) => this.all.get(k)!.amount.some((a) => a.unit === unit))).map((t) => ({ txHash: t.hash, blockHeight: t.height, blockTime: t.slot })),
  } satisfies LotReader & { tip(): Promise<{ slot: number; height: number }>; addressUtxos(a: string): Promise<UTxO[]> };
}
