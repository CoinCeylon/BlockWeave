// Schema v2: the chain as the UI sees it. READ ONLY (no wallet, no signing, no submission). Same method as the v1
// read model (src/lib/cardano/lotView.ts), plus the thing v2 adds: for every checkpoint, the public payload is
// fetched by the digest the CHAIN recorded and verified against the datum and the outputs actually spent.
//
//   current state  the one UTxO at the v2 script address holding the lot's NFT; its inline datum is the state
//   history        every transaction that touched the NFT, oldest first; each one's NFT output datum is one row
//   integrity      each row obeys the contract's rules (v2/rules.ts, mirrored from rules.ak), each transaction
//                  spends the previous output, the mint's seed derives the lot name, the last output is the
//                  current UTxO and its datum equals the last row's
//   payloads       row k's envelope is fetched from the store by checkpoint_digests[k]; its digest, asset,
//                  stage, signer and data are compared with the datum, and its previous output with the input
//                  the transaction really spent. verified | mismatch | unavailable per row.
//
// A bad history or a missing/mismatched payload never hides the lot: it is returned with the reasons, so the UI
// can show "details unavailable" or a warning instead of silently omitting or "fixing" anything. Infrastructure
// problems (network, rate limit, bad key) THROW; they are never turned into "no lots".
import type { UTxO } from "@meshsdk/core";
import { STAGES, type Stage } from "../../types";
import { ChainViewError, nameForKey, type LotViewContext, type LotViewReader } from "../lotView";
import { lotNameFromSeed } from "../lotName";
import type { Registry } from "../script";
import { decodeLotDatumV2, sameDatumV2 } from "./codecs";
import { groupOf, groupToWire, verifyCheckpointPayload, type CheckpointEnvelopeV2, type OutRef, type PayloadStatus, type WireGroup } from "./envelope";
import { PayloadCorruptError, type PayloadStore } from "./payloadStore";
import { newLotProblems, transitionProblems } from "./rules";
import type { LotDatumV2 } from "./types";

export type HistoryRowV2 = {
  stage: Stage;
  /** payment key hash of the signer recorded as holder */
  by: string;
  byName: string;
  /** POSIX ms (block time) */
  at: number;
  txHash: string;
  outputIndex: number;
  /** the digest the chain recorded for this checkpoint */
  digest: string;
  payload: { status: PayloadStatus; problems: string[] };
  /** the verified public envelope; null when unavailable. Shown only when status is "verified" */
  envelope: CheckpointEnvelopeV2 | null;
};

export type ChainInfoV2 = {
  assetUnit: string;
  policyId: string;
  scriptAddress: string;
  utxo: { txHash: string; outputIndex: number };
  /** every link of the chain history checked out (never true by default) */
  historyOk: boolean;
  problems: string[];
  /** every checkpoint's public payload was found and verified */
  payloadsOk: boolean;
  checkpointCount: number;
};

/** A v2 lot, JSON-safe: groups are in wire form (decimal strings, ISO dates), so no bigint crosses the API. */
export type ChainLotV2 = {
  schemaVersion: 2;
  lotName: string;
  lotId: string;
  stage: Stage;
  estate: string;
  estateName: string;
  holder: string;
  holderName: string;
  origin: WireGroup;
  processing: WireGroup | null;
  brokerage: WireGroup | null;
  sale: WireGroup | null;
  export: WireGroup | null;
  history: HistoryRowV2[];
  chain: ChainInfoV2;
};
export type RejectedLotV2 = { utxo: string; lotName: string | null; reason: string };
export type ChainLotListV2 = { lots: ChainLotV2[]; rejected: RejectedLotV2[] };

const HEX64 = /^[0-9a-f]{64}$/;
const ref = (r: OutRef) => `${r.txHash}#${r.outputIndex}`;
const registryOf = (ctx: LotViewContext): Registry => ({
  estate: [ctx.roleKeys.estate], factory: [ctx.roleKeys.factory], broker: [ctx.roleKeys.broker], auctioneer: [ctx.roleKeys.auctioneer], exporter: [ctx.roleKeys.exporter],
});
const wireOf = (d: LotDatumV2, stage: Stage): WireGroup | null => { const g = groupOf(d, stage); return g ? groupToWire(stage, g) : null; };

async function fetchPayload(store: PayloadStore, digest: string): Promise<{ envelope: CheckpointEnvelopeV2 | null; corrupt?: string }> {
  try { return { envelope: await store.get(digest) }; }
  catch (e) { if (e instanceof PayloadCorruptError) return { envelope: null, corrupt: e.message }; throw e; }
}

/**
 * Builds one v2 lot from the chain and verifies its payloads. Returns null when the lot has never existed on
 * this deployment. Throws ChainViewError when it existed but its present state cannot be read.
 */
export async function getChainLotV2(reader: LotViewReader, ctx: LotViewContext, store: PayloadStore, lotName: string, current?: UTxO): Promise<ChainLotV2 | null> {
  if (!HEX64.test(lotName)) throw new ChainViewError("lot name must be 64 lowercase hex characters");
  const unit = ctx.policyId + lotName;

  const hist = await reader.assetTransactions(unit);
  const holders = current ? [current] : await reader.addressUtxosWithAsset(ctx.scriptAddress, unit);
  if (hist.length === 0 && holders.length === 0) return null;
  if (holders.length === 0) throw new ChainViewError(`lot ${lotName} has history but no UTxO at the v2 LotTracker script address holds its NFT (it left the script)`);
  if (holders.length > 1) throw new ChainViewError(`${holders.length} UTxOs at the script address hold lot ${lotName}; a lot must be held by exactly one`);
  const utxo = holders[0];
  if (utxo.output.address !== ctx.scriptAddress) throw new ChainViewError("the lot's UTxO is not at the v2 LotTracker script address");
  if (utxo.output.amount.find((a) => a.unit === unit)?.quantity !== "1") throw new ChainViewError("the lot's UTxO does not hold exactly one NFT");
  if (!utxo.output.plutusData) throw new ChainViewError("the lot's UTxO has no inline datum");
  let now: LotDatumV2;
  try { now = decodeLotDatumV2(utxo.output.plutusData); } catch (e) { throw new ChainViewError(`the lot's datum does not decode as a v2 datum: ${(e as Error).message}`); }
  if (now.lotName !== lotName) throw new ChainViewError("the datum's lot_name does not equal the lot name asked for");

  const registry = registryOf(ctx);
  const problems: string[] = [];
  const rows: HistoryRowV2[] = [];
  let prev: LotDatumV2 | null = null;
  let prevRef: OutRef | null = null;

  for (let n = 0; n < hist.length; n++) {
    const h = hist[n];
    const label = n === 0 ? "mint" : `checkpoint ${n}`;
    const tx = await reader.txUtxos(h.txHash);
    if (!tx) { problems.push(`${label}: transaction ${h.txHash} is listed for the asset but not readable`); continue; }
    const outs = tx.outputs.filter((o) => !o.collateral && o.amount.some((a) => a.unit === unit));
    const out = outs.length === 1 ? outs[0] : undefined;
    let d: LotDatumV2 | null = null;
    if (out?.inlineDatum) { try { d = decodeLotDatumV2(out.inlineDatum); } catch { /* reported below */ } }
    if (!out || out.address !== ctx.scriptAddress || !d || d.lotName !== lotName) {
      problems.push(`${label}: expected one NFT output at the script address with a readable v2 datum for this lot (found ${outs.length} NFT output(s))`);
      continue;
    }

    // the outputs this transaction really consumed: for the mint, the seed that derives the lot name
    let spent: OutRef | null = null;
    let seed: OutRef | undefined;
    if (n === 0) {
      const inputs = tx.inputs.filter((i) => !i.collateral);
      seed = inputs.find((i) => lotNameFromSeed({ txHash: i.txHash, outputIndex: i.outputIndex }) === lotName);
      if (!seed) problems.push("mint: no input of the minting transaction derives this lot name");
      const bad = newLotProblems(d, lotName);
      if (bad.length) problems.push(`mint: ${bad.join("; ")}`);
      if (d.estate !== ctx.roleKeys.estate || d.holder !== d.estate) problems.push("mint: the first state is not held by the registered estate key");
    } else if (prev && prevRef) {
      const input = tx.inputs.find((i) => !i.collateral && i.txHash === prevRef!.txHash && i.outputIndex === prevRef!.outputIndex);
      if (!input) problems.push(`${label}: does not spend the previous state (${ref(prevRef)})`);
      else spent = { txHash: input.txHash, outputIndex: input.outputIndex };
      const why = transitionProblems(registry, prev, d, [d.holder]);
      if (why.length) problems.push(`${label}: ${prev.stage} -> ${d.stage} breaks the rules: ${why.join("; ")}`);
    }

    // the public payload, fetched by the digest the chain recorded
    const digest = d.checkpointDigests[n] ?? "";
    let payload: { status: PayloadStatus; problems: string[] };
    let envelope: CheckpointEnvelopeV2 | null = null;
    if (!HEX64.test(digest)) payload = { status: "mismatch", problems: ["the datum records no digest for this checkpoint"] };
    else {
      const got = await fetchPayload(store, digest);
      if (got.corrupt) payload = { status: "mismatch", problems: [`the stored payload is corrupt: ${got.corrupt}`] };
      else {
        payload = await verifyCheckpointPayload({ envelope: got.envelope, checkpointIndex: n, datumAfter: d, policyId: ctx.policyId, previousOutRef: spent, ...(seed ? { seedOutRef: seed } : {}) });
        if (payload.status === "verified") envelope = got.envelope;
      }
    }
    rows.push({ stage: d.stage, by: d.holder, byName: nameForKey(ctx, d.holder), at: h.blockTime * 1000, txHash: h.txHash, outputIndex: out.outputIndex, digest, payload, envelope });
    prev = d;
    prevRef = { txHash: h.txHash, outputIndex: out.outputIndex };
  }

  if (!prev || !prevRef) problems.push("no readable checkpoint was found in the asset history");
  else {
    if (prevRef.txHash !== utxo.input.txHash || prevRef.outputIndex !== utxo.input.outputIndex)
      problems.push(`the NFT's current UTxO (${ref(utxo.input)}) is not the last transaction's output (${ref(prevRef)})`);
    if (!sameDatumV2(prev, now)) problems.push("the datum on the current UTxO differs from the last checkpoint's datum");
  }

  const estateName = nameForKey(ctx, now.estate);
  return {
    schemaVersion: 2, lotName: now.lotName, lotId: now.lotId, stage: now.stage,
    estate: now.estate, estateName, holder: now.holder, holderName: nameForKey(ctx, now.holder),
    origin: groupToWire("Harvested", now.origin),
    processing: wireOf(now, "Processed"), brokerage: wireOf(now, "Brokered"), sale: wireOf(now, "Sold"), export: wireOf(now, "Exported"),
    history: rows,
    chain: {
      assetUnit: unit, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, utxo: { ...utxo.input },
      historyOk: problems.length === 0, problems,
      payloadsOk: rows.length === hist.length && rows.every((r) => r.payload.status === "verified"),
      checkpointCount: rows.length,
    },
  };
}

/** Every v2 lot on this deployment (one per NFT of the policy at the script address), newest activity first. */
export async function listChainLotsV2(reader: LotViewReader, ctx: LotViewContext, store: PayloadStore, opts: { concurrency?: number } = {}): Promise<ChainLotListV2> {
  const utxos = await reader.addressUtxos(ctx.scriptAddress);
  const rejected: RejectedLotV2[] = [];
  const byUnit = new Map<string, UTxO[]>();
  for (const u of utxos) {
    const mine = u.output.amount.filter((a) => a.unit.startsWith(ctx.policyId) && a.unit.length > ctx.policyId.length);
    if (mine.length === 0) continue;
    if (mine.length > 1) { rejected.push({ utxo: ref(u.input), lotName: null, reason: `holds ${mine.length} assets of the policy; a lot UTxO holds exactly one` }); continue; }
    byUnit.set(mine[0].unit, [...(byUnit.get(mine[0].unit) ?? []), u]);
  }
  const work: { lotName: string; utxo: UTxO }[] = [];
  for (const [unit, us] of byUnit) {
    const lotName = unit.slice(ctx.policyId.length);
    if (us.length > 1) { rejected.push({ utxo: us.map((u) => ref(u.input)).join(", "), lotName, reason: `${us.length} UTxOs hold this NFT; a lot must be held by exactly one` }); continue; }
    if (!HEX64.test(lotName)) { rejected.push({ utxo: ref(us[0].input), lotName, reason: "asset name is not a 64-hex lot name" }); continue; }
    work.push({ lotName, utxo: us[0] });
  }
  const lots: ChainLotV2[] = [];
  let next = 0;
  const worker = async () => {
    while (next < work.length) {
      const w = work[next++];
      try { const lot = await getChainLotV2(reader, ctx, store, w.lotName, w.utxo); if (lot) lots.push(lot); }
      catch (e) { if (!(e instanceof ChainViewError)) throw e; rejected.push({ utxo: ref(w.utxo.input), lotName: w.lotName, reason: e.message }); }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 3, work.length || 1)) }, worker));
  const lastAt = (l: ChainLotV2) => l.history[l.history.length - 1]?.at ?? 0;
  lots.sort((a, b) => lastAt(b) - lastAt(a) || a.lotName.localeCompare(b.lotName));
  return { lots, rejected };
}

