// Schema v2, server side only. Prepares UNSIGNED mint / checkpoint transactions for a browser wallet (CIP-30) to
// sign, exactly like the v1 module (src/lib/cardano/chainTx.ts), and adds what v2 needs:
//
//   1. the client sends the stage's data in WIRE form (decimal strings, ISO dates); it is parsed strictly;
//   2. the server builds the public checkpoint envelope and its digest (v2/envelope.ts);
//   3. the transaction is built and evaluated by the real v2 validator, so a bad checkpoint is refused in words;
//   4. only after a successful build is the public payload STORED, and only then is anything returned to sign.
//      A confirmed checkpoint can therefore never point at a digest nobody can open.
//
// Submission and status are schema-independent and reuse the v1 functions (submitSigned, txStatus): the token
// binds the unsigned transaction's hash, the witness must be the required signer's, and the id must not change.
//
// A payload stored for a transaction that is never signed is an orphan: harmless (it is content addressed and
// names a seed or output that nothing spends), and listed in docs/SCHEMA-V2-MVP.md as housekeeping to add.
import type { UTxO } from "@meshsdk/core";
import type { Stage } from "../../types";
import { nextStageOf, roleForStage, type CheckpointRole } from "../advanceTx";
import { ChainConfigError, TxRequestError } from "../chainApi";
import { identify, shape, signToken, type PreparedTx, type TxContext, type TxReader } from "../chainTx";
import { lotNameFromSeed } from "../lotName";
import { CHECKPOINT_PREP, ESTATE_PREP } from "../utxoPrep";
import type { Registry, RoleName } from "../script";
import { buildAdvanceTxV2, readLotUtxoV2, type AdvanceInputV2 } from "./advanceTx";
import { buildEnvelope, checkpointDigest, groupFromWire, type EvidenceCommitment, type OutRef, type StageGroup, type WireGroup } from "./envelope";
import { buildMintTxV2 } from "./mintTx";
import type { PayloadStore } from "./payloadStore";
import type { OriginV2, SaleV2 } from "./types";

/** Confirms a Midnight sale against the Midnight ledger (Person B's module). Absent today. */
export type SaleVerifierV2 = (sale: SaleV2, lotName: string) => Promise<{ ok: true } | { ok: false; reason: string }>;

export type TxContextV2 = TxContext & {
  /** where public payloads are kept; written BEFORE a transaction is handed out for signing */
  store: PayloadStore;
  saleVerifierV2?: SaleVerifierV2;
};

export type PreparedTxV2 = PreparedTx & {
  /** the checkpoint digest that goes in the datum; the payload behind it is already stored */
  digest: string;
  payloadStored: true;
};

const HEX64 = /^[0-9a-f]{64}$/;
const registryOf = (k: Record<RoleName, string>): Registry => ({ estate: [k.estate], factory: [k.factory], broker: [k.broker], auctioneer: [k.auctioneer], exporter: [k.exporter] });
const ref = (u: UTxO): OutRef => ({ txHash: u.input.txHash, outputIndex: u.input.outputIndex });

// ---- display helpers (what the wallet user reads before approving) ---------------------------------------------

export const formatKg = (g: bigint): string => `${(Number(g) / 1000).toLocaleString("en-US", { maximumFractionDigits: 3 })} kg`;
/** cents to "1,250.00" */
export const formatLkr = (cents: bigint): string => {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${whole}.${(abs % 100n).toString().padStart(2, "0")}`;
};
const fmtAda = (l: bigint) => `${(Number(l) / 1e6).toFixed(2)} tADA`;
const short = (h: string) => `${h.slice(0, 12)}…`;

function stageFacts(stage: Stage, g: StageGroup): string[] {
  const any = g as unknown as Record<string, any>;
  switch (stage) {
    case "Harvested": return [`${any.teaRegion}, ${formatKg(any.greenLeafWeightG)} of green leaf, batch ${any.harvestBatchNo}`];
    case "Processed": return [`Grade ${any.teaGrade}, ${formatKg(any.madeTeaWeightG)} made tea in ${any.packageCount} packages, invoice ${any.factoryInvoiceNo}`];
    case "Brokered": return [`Received ${formatKg(any.receivedWeightG)}, ${formatKg(any.auctionQuantityG)} listed as auction lot ${any.auctionLotNo}`];
    case "Sold": return [
      `Winner ${any.winnerId} at LKR ${formatLkr(any.winningPriceMinorPerKg)} per kg for ${formatKg(any.soldQuantityG)}, total LKR ${formatLkr(any.totalSaleMinor)}`,
      any.source === "demo-manual" ? "DEMO-MANUAL sale: typed by hand, not verified against Midnight. The label is recorded on chain." : "Midnight sale, verified against the Midnight ledger.",
    ];
    case "Exported": return [`${formatKg(any.exportedWeightG)} shipped to ${any.destinationCountry}, shipment day ${any.shipmentDay}`];
  }
}

// ---- request parsing ----------------------------------------------------------------------------------------------

function parseWire(stage: Stage, wire: unknown): StageGroup {
  if (!wire || typeof wire !== "object" || Array.isArray(wire)) throw new TxRequestError(`The ${stage} data must be an object of text values.`, 400);
  try { return groupFromWire(stage, wire as WireGroup); }
  catch (e) { throw new TxRequestError(`The ${stage} data could not be read: ${(e as Error).message}.`, 422); }
}

function parseEvidence(x: unknown): EvidenceCommitment[] {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x)) throw new TxRequestError("evidenceCommitments must be a list.", 400);
  return x as EvidenceCommitment[];
}

function eventAtOf(x: unknown, nowMs: number): string {
  if (x === undefined || x === null) return new Date(nowMs).toISOString();
  if (typeof x !== "string") throw new TxRequestError("eventAt must be an ISO 8601 UTC time such as 2026-12-04T08:30:00.000Z.", 400);
  return x;
}

async function persist(store: PayloadStore, env: Parameters<PayloadStore["put"]>[0], digest: string) {
  let stored: string;
  try { stored = await store.put(env); }
  catch (e) { throw new ChainConfigError(`The public record could not be stored, so nothing was prepared for signing: ${(e as Error).message}`); }
  if (stored !== digest) throw new ChainConfigError("The payload store returned a different digest than the one computed; nothing was prepared for signing.");
}

// ---- prepare: mint -------------------------------------------------------------------------------------------------

export async function prepareMintV2(
  reader: TxReader, ctx: TxContextV2, req: { address: unknown; lot: { lotId?: unknown; origin?: unknown; eventAt?: unknown; evidenceCommitments?: unknown } },
  nowMs = Date.now(),
): Promise<PreparedTxV2> {
  const w = identify(req.address, ctx.roleKeys);
  if (w.role !== "estate") throw new TxRequestError(w.role ? `This wallet is the ${w.role}. Only the estate wallet can mint a lot.` : "This wallet is not the registered estate wallet, so it cannot mint a lot.", 409);
  const lot = req.lot;
  if (!lot || typeof lot.lotId !== "string") throw new TxRequestError("The lot needs a lot id and its origin data.", 400);
  const origin = parseWire("Harvested", lot.origin) as OriginV2;

  const utxos = await reader.addressUtxos(w.address);
  const { collateral, spend, spendable } = shape(utxos, ESTATE_PREP, "estate");
  const { params, costModels } = await reader.protocolParams();

  // the envelope names the seed, so the lot name (the seed's hash) is known before the transaction is built
  const seedRef = ref(spend);
  const lotName = lotNameFromSeed(seedRef);
  const eventAt = eventAtOf(lot.eventAt, nowMs); // request-shape errors (400) are raised before the record is built
  const evidenceCommitments = parseEvidence(lot.evidenceCommitments);
  let digest: string;
  let env;
  try {
    env = buildEnvelope({ stage: "Harvested", assetId: ctx.policyId + lotName, lotId: lot.lotId, signerKeyHash: w.pkh, eventAt, group: origin, seedOutRef: seedRef, evidenceCommitments });
    digest = await checkpointDigest(env);
  } catch (e) { throw new TxRequestError(`The public record is not valid: ${(e as Error).message.replace(/^invalid checkpoint envelope: /, "")}`, 422); }

  let built;
  try {
    built = await buildMintTxV2({
      appliedCode: ctx.appliedCode, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, registry: registryOf(ctx.roleKeys),
      estateAddress: w.address, estatePkh: w.pkh, seed: spend, collateral, spendable: spendable.filter((u) => u.input.txHash !== spend.input.txHash || u.input.outputIndex !== spend.input.outputIndex),
      lot: { lotId: lot.lotId, origin, digest }, evaluator: ctx.evaluator, costModels, protocol: params, coinsPerUtxoByte: BigInt(params.coinsPerUtxoSize ?? 4310), nowMs,
    });
  } catch (e) { throw new TxRequestError(`Could not build the mint: ${(e as Error).message}`, 422); }

  await persist(ctx.store, env, digest); // BEFORE the transaction leaves this function
  return {
    kind: "mint", txHash: built.txHash, unsignedTx: built.unsignedTx, token: signToken(ctx.secret, built.txHash), role: "estate", lotName: built.lotName,
    ttlSlot: built.ttlSlot, toStage: "Harvested", feeLovelace: built.fee.toString(), lockedLovelace: built.lockedLovelace.toString(), digest, payloadStored: true,
    summary: [
      `Mint lot ${lot.lotId} (${short(built.lotName)})`,
      ...stageFacts("Harvested", origin),
      `Locks the passport NFT and ${fmtAda(built.lockedLovelace)} at the v2 LotTracker script`,
      `Public record ${short(digest)} is stored and its fingerprint goes on chain`,
      `Network fee ${fmtAda(built.fee)}`,
    ],
  };
}

// ---- prepare: checkpoint -------------------------------------------------------------------------------------------

const GROUP_KEY = { Processed: "processing", Brokered: "brokerage", Sold: "sale", Exported: "export" } as const;

export async function prepareAdvanceV2(
  reader: TxReader, ctx: TxContextV2, req: { address: unknown; lotName: unknown; group: unknown; eventAt?: unknown; evidenceCommitments?: unknown },
  nowMs = Date.now(),
): Promise<PreparedTxV2> {
  const w = identify(req.address, ctx.roleKeys);
  if (typeof req.lotName !== "string" || !HEX64.test(req.lotName)) throw new TxRequestError("A lot name is 64 lowercase hex characters.", 400);

  const holders = await reader.addressUtxosWithAsset(ctx.scriptAddress, ctx.policyId + req.lotName);
  if (holders.length === 0) throw new TxRequestError("No passport found for this lot on this deployment.", 409);
  if (holders.length > 1) throw new TxRequestError(`${holders.length} UTxOs hold this lot's NFT; refusing to continue.`, 409);
  const lotUtxo = holders[0];
  let current;
  try { current = readLotUtxoV2(lotUtxo, ctx.policyId, ctx.scriptAddress); } catch (e) { throw new TxRequestError((e as Error).message, 422); }
  const to = nextStageOf(current.datum.stage);
  if (!to) throw new TxRequestError(`This lot is already ${current.datum.stage}; nothing can follow it.`, 409);
  const needed = roleForStage(to);
  if (w.role !== needed)
    throw new TxRequestError(`Moving ${current.datum.stage} → ${to} must be signed by the ${needed}. ${w.role ? `This wallet is the ${w.role}.` : "This wallet is not a registered role."}`, 409);
  const role = needed as CheckpointRole;
  const group = parseWire(to, req.group);

  // a Midnight sale is only recorded once the server has confirmed it against the Midnight ledger (the D8 rule,
  // now carried by the explicit `source` field instead of a label prefix)
  if (to === "Sold" && (group as SaleV2).source === "midnight") {
    if (!ctx.saleVerifierV2) throw new TxRequestError("The Midnight auction is not connected to this server, so a Midnight result cannot be verified. Record a demo-manual sale instead.", 409);
    let v;
    try { v = await ctx.saleVerifierV2(group as SaleV2, req.lotName); } catch { throw new TxRequestError("The Midnight ledger could not be reached to verify the sale. Nothing was built.", 409); }
    if (!v.ok) throw new TxRequestError(`Midnight does not confirm this sale: ${v.reason}`, 409);
  }

  const utxos = await reader.addressUtxos(w.address);
  const { collateral, spendable } = shape(utxos, CHECKPOINT_PREP, role);
  if (spendable.length === 0) throw new TxRequestError(`Your ${role} wallet has no pure-ADA UTxO to pay the fee.`, 409);
  const { params, costModels } = await reader.protocolParams();

  const eventAt = eventAtOf(req.eventAt, nowMs); // request-shape errors (400) are raised before the record is built
  const evidenceCommitments = parseEvidence(req.evidenceCommitments);
  let digest: string;
  let env;
  try {
    env = buildEnvelope({ stage: to, assetId: ctx.policyId + req.lotName, lotId: current.datum.lotId, signerKeyHash: w.pkh, eventAt, group, previousOutRef: ref(lotUtxo), evidenceCommitments });
    digest = await checkpointDigest(env);
  } catch (e) { throw new TxRequestError(`The public record is not valid: ${(e as Error).message.replace(/^invalid checkpoint envelope: /, "")}`, 422); }

  let built;
  try {
    const advance = { digest, [GROUP_KEY[to as keyof typeof GROUP_KEY]]: group } as unknown as AdvanceInputV2;
    built = await buildAdvanceTxV2({
      appliedCode: ctx.appliedCode, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, registry: registryOf(ctx.roleKeys),
      role, roleAddress: w.address, rolePkh: w.pkh, lot: lotUtxo, collateral, spendable, advance,
      evaluator: ctx.evaluator, costModels, protocol: params, coinsPerUtxoByte: BigInt(params.coinsPerUtxoSize ?? 4310), nowMs,
    });
  } catch (e) { throw new TxRequestError(`Could not build the checkpoint: ${(e as Error).message}`, 422); }

  await persist(ctx.store, env, digest); // BEFORE the transaction leaves this function
  return {
    kind: "advance", txHash: built.txHash, unsignedTx: built.unsignedTx, token: signToken(ctx.secret, built.txHash), role, lotName: built.lotName,
    ttlSlot: built.ttlSlot, toStage: built.toStage, feeLovelace: built.fee.toString(), lockedLovelace: built.lockedLovelace.toString(), digest, payloadStored: true,
    summary: [
      `Record checkpoint ${built.fromStage} → ${built.toStage} on lot ${current.datum.lotId} (${short(built.lotName)}), signed by the ${role}`,
      ...stageFacts(to, group),
      `Public record ${short(digest)} is stored and its fingerprint goes on chain`,
      `Network fee ${fmtAda(built.fee)}`,
    ],
  };
}

