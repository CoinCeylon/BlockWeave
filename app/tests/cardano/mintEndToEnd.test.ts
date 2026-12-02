// End to end, offline: the REAL builder, the REAL compiled validator (evaluated by Scalus), REAL
// signing with a throwaway wallet, the REAL runner and verifier. Only the chain itself is faked,
// and the fake chain is derived from the bytes of the transaction that was actually submitted.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  MeshWallet, deserializeAddress, resolveTxHash, type UTxO,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus, deserializeTx } from "@meshsdk/core-cst";
import { deriveScript, lotTrackerCode, type Blueprint, type Registry } from "../../src/lib/cardano/script";
import { buildMintTx } from "../../src/lib/cardano/mintTx";
import { runMint, type Journal, type MintDeps } from "../../scripts/cardano/mintRunner";
import { verifyLot, type LotReader } from "../../scripts/cardano/mintVerify";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.json"), "utf8"));
const COST_MODELS = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
const mk = async () => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const addr = await w.getChangeAddress();
  return { w, addr, pkh: deserializeAddress(addr).pubKeyHash };
};
const arr = (x: any): any[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values()));

test("estate mints a lot through the runner; the verifier accepts what the real tx put on chain", async () => {
  const [estate, f, b, a, x] = await Promise.all([mk(), mk(), mk(), mk(), mk()]);
  const reg: Registry = { estate: [estate.pkh], factory: [f.pkh], broker: [b.pkh], auctioneer: [a.pkh], exporter: [x.pkh] };
  const script = deriveScript(lotTrackerCode(bp), reg);

  const utxos: UTxO[] = [
    { input: { txHash: "aa".repeat(32), outputIndex: 0 }, output: { address: estate.addr, amount: [{ unit: "lovelace", quantity: "9934800000" }] } },
    { input: { txHash: "bb".repeat(32), outputIndex: 0 }, output: { address: estate.addr, amount: [{ unit: "lovelace", quantity: "5000000" }] } },
  ];
  const evaluator = (() => {
    const s = new OfflineEvaluatorScalus({ fetchUTxOs: async () => { throw new Error("no chain"); } } as any, "preprod", undefined, COST_MODELS);
    return { evaluateTx: (tx: string, extra?: UTxO[], chained?: string[]) => s.evaluateTx(tx, [...(extra ?? []), ...utxos], chained) };
  })();

  // the fake chain: filled in from the submitted transaction's own bytes
  let submitted: string | null = null;
  let slot = 100;
  const tx = () => (submitted ? deserializeTx(submitted) : null);
  const reader: LotReader = {
    assetInfo: async (unit) => {
      const t = tx(); if (!t) return null;
      const mint: Map<string, bigint> = (t.body() as any).mint();
      if (!mint?.has(unit)) return null;
      return { unit, policyId: unit.slice(0, 56), quantity: mint.get(unit)!, mintOrBurnCount: 1, initialMintTxHash: resolveTxHash(submitted!) };
    },
    assetTransactions: async () => (submitted ? [{ txHash: resolveTxHash(submitted), blockHeight: 1, blockTime: 1 }] : []),
    addressUtxosWithAsset: async (address, unit) => {
      const t = tx(); if (!t) return [];
      const id = resolveTxHash(submitted!);
      return arr((t.body() as any).outputs())
        .map((o, i) => ({ o, i }))
        .filter(({ o }) => o.address().toBech32() === address && o.amount().multiasset()?.has(unit))
        .map(({ o, i }) => ({ input: { txHash: id, outputIndex: i }, output: { address, amount: [{ unit: "lovelace", quantity: String(o.amount().coin()) }, { unit, quantity: "1" }], plutusData: o.datum()?.asInlineData()?.toCbor() } }));
    },
    txUtxos: async () => {
      const t = tx(); if (!t) return null;
      const body: any = t.body();
      const collateral = new Set(arr(body.collateral()).map((i: any) => `${i.transactionId()}#${i.index()}`));
      return {
        inputs: [
          ...arr(body.inputs()).map((i: any) => ({ txHash: String(i.transactionId()), outputIndex: Number(i.index()), address: estate.addr, collateral: false })),
          ...[...collateral].map((c) => ({ txHash: c.split("#")[0], outputIndex: Number(c.split("#")[1]), address: estate.addr, collateral: true })),
        ],
        outputs: arr(body.outputs()).map((o: any, i: number) => ({
          outputIndex: i, address: o.address().toBech32(), collateral: false,
          amount: [{ unit: "lovelace", quantity: String(o.amount().coin()) }, ...Array.from((o.amount().multiasset() ?? new Map()).entries() as Iterable<[string, bigint]>).map(([unit, q]) => ({ unit, quantity: String(q) }))],
          inlineDatum: o.datum()?.asInlineData()?.toCbor() ?? null,
        })),
      };
    },
    txDetail: async () => (submitted ? { block: "blk", blockHeight: 1, slot, fee: 1n, validContract: true } : null),
  };

  let journal: Journal = { entries: [] };
  const logs: string[] = [];
  const lot = { region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20), note: "First flush" };
  const ctx = { policyId: script.policyId, scriptAddress: script.scriptAddress, estatePkh: estate.pkh };

  const deps: MintDeps = {
    estateAddress: estate.addr, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress,
    utxos: async () => utxos,
    tip: async () => ({ slot, height: 1 }),
    txDetail: reader.txDetail,
    build: ({ seed, collateral, spendable }) =>
      buildMintTx({ ...script, estateAddress: estate.addr, estatePkh: estate.pkh, seed, collateral, spendable, lot, evaluator, costModels: COST_MODELS, nowMs: Date.UTC(2026, 10, 26) }),
    sign: async (unsigned, expected) => {
      const signed = await estate.w.signTx(unsigned);
      assert.equal(resolveTxHash(signed), expected);
      return signed;
    },
    submit: async (signed) => { submitted = signed; return resolveTxHash(signed); },
    verify: (e) => verifyLot(reader, ctx, e.lotName, { txHash: e.txHash, datum: e.datum, seed: e.seed }),
    journal: { read: () => structuredClone(journal), write: (j) => { journal = structuredClone(j); } },
    confirm: async () => true,
    log: (l) => logs.push(l),
    sleep: async () => {},
    now: () => "2026-11-26T00:00:00Z",
  };

  const code = await runMint(deps, { lot, dryRun: false, recover: false, resubmit: false, timeoutMs: 10_000, pollMs: 1000 });
  const text = logs.join("\n");
  assert.equal(code, 0, text);
  assert.match(text, /All checks passed/);
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0].status, "confirmed");
  assert.equal(journal.entries[0].datum.stage, "Harvested");
  assert.equal(journal.entries[0].datum.holder, estate.pkh);

  // the signed transaction really carries the estate's signature
  const witnesses: any = deserializeTx(submitted!).witnessSet();
  assert.equal(arr(witnesses.vkeys()).length, 1);
});
