// D6: the chain as the UI sees it. Reads the lot passports from Cardano and returns the SAME shape the
// mock data source returns (`LotWithHistory`, see ../types.ts), plus a `chain` block with what the UI
// needs to show provenance honestly. READ ONLY: this module has no wallet, no signing and no submission.
//
// How a lot is read:
//   current state  the one UTxO at the LotTracker script address that holds the lot's NFT; its inline
//                  datum IS the state (stage, holder, note, sale, origin fields)
//   history        every transaction that touched the NFT, oldest first (Blockfrost asset history). Each
//                  transaction's NFT output carries the datum that checkpoint wrote, so one transaction
//                  is one row of the journey: stage, who (key hash), note, block time, tx hash
//   integrity      the history is walked and every link checked: the first row is a fresh Harvested lot
//                  held by the estate, each next transaction spends the previous output, moves exactly one
//                  stage forward, leaves the origin fields alone and is held by the registered key for that
//                  stage, and the last output is the NFT's current UTxO. Anything off is listed in
//                  `chain.problems` and `chain.historyOk` is false. The lot is still returned so the UI can
//                  warn; it is never silently dropped or "fixed".
//
// Not checked here (use `npm run cardano:verify` for the full proof): that the first transaction really
// minted the NFT with a uniqueness proof, and that the validator ran (Blockfrost lists only valid
// transactions for an asset, but this module does not re-check it).
//
// Infrastructure problems (network, rate limit, bad key) THROW; they are never turned into "no lots".
import type { UTxO } from "@meshsdk/core";
import { advanceViolations, nextStageOf, roleForStage } from "./advanceTx";
import { decodeLotDatum, sameDatum, type LotDatumFields } from "./codecs";
import type { RoleName } from "./script";
import type { Checkpoint, Lot, LotWithHistory } from "../types";

/** The reads this module needs. The strict Blockfrost client (scripts/cardano/blockfrost.ts) satisfies it. */
export type LotViewReader = {
  addressUtxos(address: string): Promise<UTxO[]>;
  addressUtxosWithAsset(address: string, unit: string): Promise<UTxO[]>;
  assetTransactions(unit: string): Promise<{ txHash: string; blockHeight: number; blockTime: number }[]>;
  txUtxos(txHash: string): Promise<{
    inputs: { txHash: string; outputIndex: number; address: string; collateral: boolean }[];
    outputs: { outputIndex: number; address: string; amount: { unit: string; quantity: string }[]; inlineDatum: string | null; collateral: boolean }[];
  } | null>;
};

export type LotViewContext = {
  policyId: string;
  scriptAddress: string;
  /** registered key hash per role (the deployment manifest's `roles`) */
  roleKeys: Record<RoleName, string>;
  /** optional display names by key hash (names are NOT on chain); defaults to the role label */
  names?: Record<string, string>;
};

export type ChainInfo = {
  assetUnit: string; // policy id + lot name
  policyId: string;
  scriptAddress: string;
  /** where the NFT is now */
  utxo: { txHash: string; outputIndex: number };
  /** true when every link of the history checked out (see the file comment). Never true by default. */
  historyOk: boolean;
  problems: string[];
  checkpointCount: number;
};

/** A `LotWithHistory` (exactly what the UI already renders) plus how far the chain backs it up. */
export type ChainLot = LotWithHistory & { chain: ChainInfo };

export type RejectedLot = { utxo: string; lotName: string | null; reason: string };
export type ChainLotList = { lots: ChainLot[]; rejected: RejectedLot[] };

export class ChainViewError extends Error {}

const HEX64 = /^[0-9a-f]{64}$/;
export const ROLE_LABEL: Record<RoleName, string> = { estate: "Estate", factory: "Factory", broker: "Broker", auctioneer: "Auction house", exporter: "Exporter" };
const ref = (r: { txHash: string; outputIndex: number }) => `${r.txHash}#${r.outputIndex}`;

/** Display name for a key hash: explicit name, else the registered role, else a short unregistered marker. */
export function nameForKey(ctx: LotViewContext, key: string): string {
  const named = ctx.names?.[key];
  if (named) return named;
  const role = (Object.entries(ctx.roleKeys) as [RoleName, string][]).find(([, k]) => k === key)?.[0];
  return role ? ROLE_LABEL[role] : `Unregistered key ${key.slice(0, 8)}…`;
}

function lotFrom(ctx: LotViewContext, d: LotDatumFields): Lot {
  return {
    lotName: d.lotName, estate: d.estate, estateName: nameForKey(ctx, d.estate),
    region: d.region, grade: d.grade, weightKg: d.weightKg, harvestDate: d.harvestDate,
    stage: d.stage, holder: d.holder, note: d.note, sale: d.sale ? { ...d.sale } : null,
  };
}

/**
 * Builds one lot from the chain. Returns null when the lot has never existed on this deployment (no
 * transactions for its NFT). Throws ChainViewError when it did exist but its present state cannot be
 * read (NFT not at the script, held twice, datum missing or undecodable).
 * `current` lets the list call hand in the UTxO it already fetched.
 */
export async function getChainLot(reader: LotViewReader, ctx: LotViewContext, lotName: string, current?: UTxO): Promise<ChainLot | null> {
  if (!HEX64.test(lotName)) throw new ChainViewError("lot name must be 64 lowercase hex characters");
  const unit = ctx.policyId + lotName;

  const hist = await reader.assetTransactions(unit);
  const holders = current ? [current] : await reader.addressUtxosWithAsset(ctx.scriptAddress, unit);
  if (hist.length === 0 && holders.length === 0) return null;
  if (holders.length === 0) throw new ChainViewError(`lot ${lotName} has history but no UTxO at the LotTracker script address holds its NFT (it left the script)`);
  if (holders.length > 1) throw new ChainViewError(`${holders.length} UTxOs at the script address hold lot ${lotName}; a lot must be held by exactly one`);
  const utxo = holders[0];
  if (utxo.output.address !== ctx.scriptAddress) throw new ChainViewError("the lot's UTxO is not at the LotTracker script address");
  if (utxo.output.amount.find((a) => a.unit === unit)?.quantity !== "1") throw new ChainViewError("the lot's UTxO does not hold exactly one NFT");
  if (!utxo.output.plutusData) throw new ChainViewError(`the lot's UTxO has no inline datum`);
  let now: LotDatumFields;
  try { now = decodeLotDatum(utxo.output.plutusData); } catch (e) { throw new ChainViewError(`the lot's datum does not decode: ${(e as Error).message}`); }
  if (now.lotName !== lotName) throw new ChainViewError("the datum's lot_name does not equal the lot name asked for");

  const problems: string[] = [];
  const history: Checkpoint[] = [];
  let prev: LotDatumFields | null = null;
  let prevRef: { txHash: string; outputIndex: number } | null = null;
  const keyIs = (k: string, role: RoleName) => ctx.roleKeys[role] === k;

  for (let n = 0; n < hist.length; n++) {
    const h = hist[n];
    const label = n === 0 ? "mint" : `checkpoint ${n}`;
    const tx = await reader.txUtxos(h.txHash);
    if (!tx) { problems.push(`${label}: transaction ${h.txHash} is listed for the asset but not readable`); continue; }
    const outs = tx.outputs.filter((o) => !o.collateral && o.amount.some((a) => a.unit === unit));
    const out = outs.length === 1 ? outs[0] : undefined;
    let d: LotDatumFields | null = null;
    if (out?.inlineDatum) { try { d = decodeLotDatum(out.inlineDatum); } catch { /* reported below */ } }
    if (!out || out.address !== ctx.scriptAddress || !d || d.lotName !== lotName) {
      problems.push(`${label}: expected one NFT output at the script address with a readable datum for this lot (found ${outs.length} NFT output(s))`);
      continue;
    }
    history.push({ stage: d.stage, by: d.holder, byName: nameForKey(ctx, d.holder), note: d.note, at: h.blockTime * 1000, txHash: h.txHash });

    if (n === 0) {
      if (!(d.stage === "Harvested" && d.holder === d.estate && keyIs(d.estate, "estate") && d.sale === null))
        problems.push("mint: the first state is not a fresh Harvested lot held by the registered estate key with no sale");
    } else if (prev && prevRef) {
      if (!tx.inputs.some((i) => !i.collateral && i.txHash === prevRef!.txHash && i.outputIndex === prevRef!.outputIndex))
        problems.push(`${label}: does not spend the previous state (${ref(prevRef)})`);
      const why = advanceViolations(prev, d, d.holder);
      if (why.length) problems.push(`${label}: ${prev.stage} -> ${d.stage} breaks the rules: ${why.join("; ")}`);
      const next = nextStageOf(prev.stage);
      if (!next || !keyIs(d.holder, roleForStage(next))) problems.push(`${label}: not held by the registered ${next ? roleForStage(next) : "next"} key`);
    }
    prev = d;
    prevRef = { txHash: h.txHash, outputIndex: out.outputIndex };
  }

  if (!prev || !prevRef) problems.push("no readable checkpoint was found in the asset history");
  else {
    if (prevRef.txHash !== utxo.input.txHash || prevRef.outputIndex !== utxo.input.outputIndex)
      problems.push(`the NFT's current UTxO (${ref(utxo.input)}) is not the last transaction's output (${ref(prevRef)})`);
    if (!sameDatum(prev, now)) problems.push("the datum on the current UTxO differs from the last checkpoint's datum");
  }

  return {
    ...lotFrom(ctx, now),
    history,
    chain: { assetUnit: unit, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, utxo: { ...utxo.input }, historyOk: problems.length === 0, problems, checkpointCount: history.length },
  };
}

/**
 * Every lot on this deployment: one per NFT of the policy sitting at the script address. A UTxO that
 * cannot be a lot (several policy assets, quantity other than 1, duplicate holder, bad datum) is listed in
 * `rejected` with the reason instead of being hidden. Newest activity first.
 */
export async function listChainLots(reader: LotViewReader, ctx: LotViewContext, opts: { concurrency?: number } = {}): Promise<ChainLotList> {
  const utxos = await reader.addressUtxos(ctx.scriptAddress);
  const rejected: RejectedLot[] = [];
  const byUnit = new Map<string, UTxO[]>();
  for (const u of utxos) {
    const mine = u.output.amount.filter((a) => a.unit.startsWith(ctx.policyId) && a.unit.length > ctx.policyId.length);
    if (mine.length === 0) continue; // ADA-only or foreign tokens at the script address: not a lot
    if (mine.length > 1) { rejected.push({ utxo: ref(u.input), lotName: null, reason: `holds ${mine.length} assets of the policy; a lot UTxO holds exactly one` }); continue; }
    const unit = mine[0].unit;
    byUnit.set(unit, [...(byUnit.get(unit) ?? []), u]);
  }

  const work: { lotName: string; utxo: UTxO }[] = [];
  for (const [unit, us] of byUnit) {
    const lotName = unit.slice(ctx.policyId.length);
    if (us.length > 1) { rejected.push({ utxo: us.map((u) => ref(u.input)).join(", "), lotName, reason: `${us.length} UTxOs hold this NFT; a lot must be held by exactly one` }); continue; }
    if (!HEX64.test(lotName)) { rejected.push({ utxo: ref(us[0].input), lotName, reason: "asset name is not a 64-hex lot name" }); continue; }
    work.push({ lotName, utxo: us[0] });
  }

  const lots: ChainLot[] = [];
  let next = 0;
  const worker = async () => {
    while (next < work.length) {
      const w = work[next++];
      try {
        const lot = await getChainLot(reader, ctx, w.lotName, w.utxo);
        if (lot) lots.push(lot);
      } catch (e) {
        if (!(e instanceof ChainViewError)) throw e; // network and rate-limit errors must not look like "no lots"
        rejected.push({ utxo: ref(w.utxo.input), lotName: w.lotName, reason: e.message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 3, work.length || 1)) }, worker));

  const lastAt = (l: ChainLot) => l.history[l.history.length - 1]?.at ?? 0;
  lots.sort((a, b) => lastAt(b) - lastAt(a) || a.lotName.localeCompare(b.lotName));
  return { lots, rejected };
}
