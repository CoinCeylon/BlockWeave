// The public CHECKPOINT ENVELOPE of schema v2 (TeaTrail-Full-Schema.md sections 5 to 7): the human-readable public
// record of one checkpoint, whose SHA-256 digest is appended to the datum's `checkpoint_digests`.
//
//   digest = SHA-256( UTF8("TeaTrail/checkpoint/v2\n") || UTF8( RFC 8785 canonical JSON of the envelope ) )
//
// The envelope binds what the datum cannot: the asset, the role and participant, the signer, the previous output
// (or the mint seed), the declaration version, the declared event time and the evidence commitments. Its `data`
// repeats the stage's on-chain group in WIRE form (quantities as decimal strings, dates as YYYY-MM-DD, instants as
// ISO 8601 UTC), so the read side can check the stored payload against the real datum field for field.
//
// MVP simplification (documented in docs/SCHEMA-V2-MVP.md): `data` carries exactly the on-chain group, no extra
// optional fields. The transaction's own hash, output index and block time are NEVER part of the preimage; they only
// exist after submission.
import { STAGES, type Stage } from "../../types";
import { canonicalize, digestOfCanonical } from "./canonical";
import { MAX_TEXT_BYTES, dateFromDayNumber, dayNumberFromDate } from "./codecs";
import type { BrokerageV2, ExportV2, LotDatumV2, OriginV2, ProcessingV2, SaleV2 } from "./types";

export const ENVELOPE_SCHEMA_VERSION = 2;
export const DECLARATION_VERSION = "2.0";
/** the spec's bound: 16 evidence commitments per checkpoint */
export const MAX_EVIDENCE_COMMITMENTS = 16;

export type Role = "Estate" | "Factory" | "Broker" | "Auctioneer" | "Exporter";
const ROLE_OF_STAGE: Record<Stage, Role> = { Harvested: "Estate", Processed: "Factory", Brokered: "Broker", Sold: "Auctioneer", Exported: "Exporter" };

export type OutRef = { txHash: string; outputIndex: number };
export type EvidenceCommitment = { kind: string; digestAlgorithm: "SHA-256"; digestHex: string; documentRef?: string };
/** A stage group in wire form: every value is a string, or null for an absent optional reference. */
export type WireGroup = Record<string, string | null>;

export type CheckpointEnvelopeV2 = {
  schemaVersion: 2;
  network: "preprod";
  /** policy id (56 hex) followed by the asset name (64 hex) */
  assetId: string;
  lotId: string;
  role: Role;
  /** the stage group's own participant id (estateId, factoryId, ...) */
  participantId: string;
  signerKeyHash: string;
  previousStage: Stage | null;
  nextStage: Stage;
  /** the declared business event time, ISO 8601 UTC with milliseconds; not the block time */
  eventAt: string;
  declarationVersion: "2.0";
  data: WireGroup;
  evidenceCommitments: EvidenceCommitment[];
  /** the lot UTxO this checkpoint spends; null for the mint */
  previousOutRef: OutRef | null;
  /** the mint's seed UTxO; present only at Harvested */
  seedOutRef?: OutRef;
};

// ---- wire <-> on-chain group tables -------------------------------------------------------------------

type Kind = "text" | "int" | "day" | "ms" | "hex" | "optText" | "enum";
type Row = readonly [onChain: string, wire: string, Kind];
type Table = { rows: ReadonlyArray<Row>; constants: Readonly<Record<string, string>> };

const T = (rows: ReadonlyArray<Row>, constants: Record<string, string> = {}): Table => ({ rows, constants });

const GROUPS: Record<Stage, Table> = {
  Harvested: T([
    ["estateId", "estateId", "text"], ["estateName", "estateName", "text"], ["teaLandRegistrationNo", "teaLandRegistrationNo", "text"],
    ["teaRegion", "teaRegion", "text"], ["harvestBatchNo", "harvestBatchNo", "text"], ["harvestDay", "harvestDate", "day"],
    ["greenLeafWeightG", "greenLeafWeightG", "int"], ["intendedFactoryId", "intendedFactoryId", "text"],
  ], { originCountry: "LK" }),
  Processed: T([
    ["factoryId", "factoryId", "text"], ["factoryRegistrationNo", "factoryRegistrationNo", "text"], ["leafReceivedDay", "leafReceivedDate", "day"],
    ["receivedGreenLeafWeightG", "receivedGreenLeafWeightG", "int"], ["rejectedLeafWeightG", "rejectedLeafWeightG", "int"],
    ["manufacturingBatchNo", "manufacturingBatchNo", "text"], ["manufacturingDay", "manufacturingDate", "day"], ["teaType", "teaType", "text"],
    ["manufacturingMethod", "manufacturingMethod", "text"], ["teaGrade", "teaGrade", "text"], ["madeTeaWeightG", "madeTeaWeightG", "int"],
    ["factoryInvoiceNo", "factoryInvoiceNo", "text"], ["sellingMark", "sellingMark", "text"], ["packageCount", "packageCount", "int"],
    ["dispatchNetWeightG", "dispatchNetWeightG", "int"],
  ]),
  Brokered: T([
    ["brokerId", "brokerId", "text"], ["brokerRegistrationNo", "brokerRegistrationNo", "text"], ["brokerCode", "brokerCode", "text"],
    ["receivedDay", "brokerReceivedDate", "day"], ["receivedWeightG", "brokerReceivedWeightG", "int"],
    ["receivedPackageCount", "receivedPackageCount", "int"], ["sampleWeightG", "sampleWeightG", "int"], ["auctionSaleNo", "auctionSaleNo", "text"],
    ["auctionLotNo", "auctionLotNo", "text"], ["auctionQuantityG", "auctionQuantityG", "int"], ["scheduledAuctionDay", "scheduledAuctionDate", "day"],
  ]),
  Sold: T([
    ["auctioneerId", "auctioneerId", "text"], ["saleAttemptId", "saleAttemptId", "text"], ["source", "source", "enum"],
    ["midnightAuctionId", "midnightAuctionId", "optText"], ["midnightResultRef", "midnightResultRef", "optText"], ["winnerId", "winnerId", "text"],
    ["winningPriceMinorPerKg", "winningPriceMinorPerKg", "int"], ["soldQuantityG", "soldQuantityG", "int"], ["totalSaleMinor", "totalSaleMinor", "int"],
    ["finalizedAtMs", "auctionFinalizedAt", "ms"], ["saleConfirmationNo", "saleConfirmationNo", "text"],
  ], { currency: "LKR", priceBasis: "per-kg" }),
  Exported: T([
    ["exporterId", "exporterId", "text"], ["exporterRegistrationNo", "exporterRegistrationNo", "text"], ["receivedDay", "exporterReceivedDate", "day"],
    ["receivedWeightG", "exporterReceivedWeightG", "int"], ["finalProductBatchNo", "finalProductBatchNo", "text"], ["packagingType", "packagingType", "enum"],
    ["destinationCountry", "destinationCountry", "text"], ["exportedWeightG", "exportedWeightG", "int"], ["shipmentDay", "actualShipmentDate", "day"],
    ["shipmentCommitment", "shipmentCommitment", "hex"], ["authorizationCommitment", "authorizationCommitment", "hex"], ["cusdecCommitment", "cusdecCommitment", "hex"],
  ]),
};

/** One field of a stage's wire form, for building forms: the key the client sends, its kind, and the fixed value if it is a constant. */
export type WireField = { key: string; kind: Kind | "constant"; constant?: string };
export function wireFieldsOf(stage: Stage): WireField[] {
  const t = GROUPS[stage];
  return [...t.rows.map(([, wire, kind]) => ({ key: wire, kind })), ...Object.entries(t.constants).map(([key, constant]) => ({ key, kind: "constant" as const, constant }))];
}

/** the id field that names the participant who signed each stage */
const PARTICIPANT_KEY: Record<Stage, string> = { Harvested: "estateId", Processed: "factoryId", Brokered: "brokerId", Sold: "auctioneerId", Exported: "exporterId" };

const INT = /^-?(0|[1-9]\d*)$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX56 = /^[0-9a-f]{56}$/;
const HEX120 = /^[0-9a-f]{120}$/;

export type StageGroup = OriginV2 | ProcessingV2 | BrokerageV2 | SaleV2 | ExportV2;

/** The datum's group for a stage (null when the datum has not reached it). */
export function groupOf(d: LotDatumV2, stage: Stage): StageGroup | null {
  return ({ Harvested: d.origin, Processed: d.processing, Brokered: d.brokerage, Sold: d.sale, Exported: d.export } as Record<Stage, StageGroup | null>)[stage];
}

const isoOfMs = (ms: bigint): string => {
  if (ms < 0n || ms > 8_640_000_000_000_000n) throw new Error(`timestamp ${ms} is out of range`);
  return new Date(Number(ms)).toISOString();
};
const msOfIso = (s: string): bigint => {
  if (!INSTANT.test(s)) throw new Error(`"${s}" is not an ISO 8601 UTC instant with milliseconds (YYYY-MM-DDTHH:mm:ss.sssZ)`);
  const t = Date.parse(s);
  if (!Number.isFinite(t) || new Date(t).toISOString() !== s) throw new Error(`"${s}" is not a real instant`);
  return BigInt(t);
};

/** A stage group in wire form. Throws if the group is not a well-formed group of that stage. */
export function groupToWire(stage: Stage, group: StageGroup): WireGroup {
  const t = GROUPS[stage];
  const out: WireGroup = {};
  for (const [onChain, wire, kind] of t.rows) {
    const v = (group as unknown as Record<string, unknown>)[onChain];
    switch (kind) {
      case "text": case "enum": case "hex":
        if (typeof v !== "string") throw new Error(`${stage}.${onChain}: expected text`);
        out[wire] = v; break;
      case "optText":
        if (v !== null && typeof v !== "string") throw new Error(`${stage}.${onChain}: expected text or null`);
        out[wire] = v as string | null; break;
      case "int":
        if (typeof v !== "bigint") throw new Error(`${stage}.${onChain}: expected a bigint`);
        out[wire] = v.toString(); break;
      case "day":
        if (typeof v !== "bigint") throw new Error(`${stage}.${onChain}: expected a bigint day number`);
        out[wire] = dateFromDayNumber(v); break;
      case "ms":
        if (typeof v !== "bigint") throw new Error(`${stage}.${onChain}: expected a bigint timestamp`);
        out[wire] = isoOfMs(v); break;
    }
  }
  for (const [k, v] of Object.entries(t.constants)) out[k] = v;
  return out;
}

/** The inverse of groupToWire. Strict: unknown keys, missing keys, wrong constants and malformed values throw. */
export function groupFromWire(stage: Stage, wire: WireGroup): StageGroup {
  const t = GROUPS[stage];
  const expected = new Set([...t.rows.map((r) => r[1]), ...Object.keys(t.constants)]);
  for (const k of Object.keys(wire)) if (!expected.has(k)) throw new Error(`${stage}: unexpected field "${k}" in the payload`);
  for (const k of expected) if (!(k in wire)) throw new Error(`${stage}: missing field "${k}" in the payload`);
  for (const [k, v] of Object.entries(t.constants)) if (wire[k] !== v) throw new Error(`${stage}.${k} must be "${v}"`);
  const out: Record<string, unknown> = {};
  for (const [onChain, key, kind] of t.rows) {
    const v = wire[key];
    switch (kind) {
      case "text": case "enum": case "hex":
        if (typeof v !== "string") throw new Error(`${stage}.${key}: expected a string`);
        out[onChain] = v; break;
      case "optText":
        if (v !== null && typeof v !== "string") throw new Error(`${stage}.${key}: expected a string or null`);
        out[onChain] = v; break;
      case "int":
        if (typeof v !== "string" || !INT.test(v)) throw new Error(`${stage}.${key}: expected a decimal integer string`);
        out[onChain] = BigInt(v); break;
      case "day":
        if (typeof v !== "string") throw new Error(`${stage}.${key}: expected a YYYY-MM-DD date`);
        out[onChain] = dayNumberFromDate(v); break;
      case "ms":
        if (typeof v !== "string") throw new Error(`${stage}.${key}: expected an ISO instant`);
        out[onChain] = msOfIso(v); break;
    }
  }
  return out as unknown as StageGroup;
}

// ---- building ------------------------------------------------------------------------------------------

export type BuildEnvelopeArgs = {
  stage: Stage;
  /** policy id + asset name */
  assetId: string;
  lotId: string;
  signerKeyHash: string;
  /** ISO 8601 UTC with milliseconds: when the declared event happened */
  eventAt: string;
  group: StageGroup;
  evidenceCommitments?: EvidenceCommitment[];
  /** the lot UTxO being spent (every stage after the mint) */
  previousOutRef?: OutRef;
  /** the mint's seed UTxO (the mint only) */
  seedOutRef?: OutRef;
};

export function buildEnvelope(a: BuildEnvelopeArgs): CheckpointEnvelopeV2 {
  const i = STAGES.indexOf(a.stage);
  if (i < 0) throw new Error(`unknown stage ${a.stage}`);
  const data = groupToWire(a.stage, a.group);
  const participantId = data[PARTICIPANT_KEY[a.stage]] as string;
  const env: CheckpointEnvelopeV2 = {
    schemaVersion: ENVELOPE_SCHEMA_VERSION,
    network: "preprod",
    assetId: a.assetId,
    lotId: a.lotId,
    role: ROLE_OF_STAGE[a.stage],
    participantId,
    signerKeyHash: a.signerKeyHash,
    previousStage: i === 0 ? null : STAGES[i - 1],
    nextStage: a.stage,
    eventAt: a.eventAt,
    declarationVersion: DECLARATION_VERSION,
    data,
    evidenceCommitments: a.evidenceCommitments ?? [],
    previousOutRef: i === 0 ? null : (a.previousOutRef ?? null),
    ...(i === 0 && a.seedOutRef ? { seedOutRef: a.seedOutRef } : {}),
  };
  const problems = envelopeProblems(env);
  if (problems.length) throw new Error(`invalid checkpoint envelope: ${problems.join("; ")}`);
  return env;
}

const textOk = (s: unknown): s is string => typeof s === "string" && Buffer.byteLength(s, "utf8") >= 1 && Buffer.byteLength(s, "utf8") <= MAX_TEXT_BYTES && s === s.normalize("NFC");
const outRefOk = (r: unknown): r is OutRef => !!r && typeof r === "object" && HEX64.test((r as OutRef).txHash) && Number.isSafeInteger((r as OutRef).outputIndex) && (r as OutRef).outputIndex >= 0 && Object.keys(r as object).length === 2;

/** Everything wrong with an envelope by itself (not against the chain). Empty means well formed. */
export function envelopeProblems(e: CheckpointEnvelopeV2): string[] {
  const out: string[] = [];
  const need = (ok: boolean, m: string) => { if (!ok) out.push(m); };
  need(e.schemaVersion === ENVELOPE_SCHEMA_VERSION, "schemaVersion must be 2");
  need(e.network === "preprod", "network must be preprod");
  need(typeof e.assetId === "string" && HEX120.test(e.assetId), "assetId must be 56 hex policy characters followed by 64 hex asset-name characters");
  need(textOk(e.lotId), "lotId must be 1 to 96 NFC-normalised bytes");
  const i = STAGES.indexOf(e.nextStage);
  need(i >= 0, "nextStage is not a stage");
  if (i >= 0) {
    need(e.role === ROLE_OF_STAGE[e.nextStage] && e.role === ROLE_OF_STAGE[STAGES[i]], `the role for ${e.nextStage} is ${ROLE_OF_STAGE[e.nextStage]}`);
    need(e.previousStage === (i === 0 ? null : STAGES[i - 1]), `previousStage must be ${i === 0 ? "null" : STAGES[i - 1]}`);
    if (i === 0) {
      need(e.previousOutRef === null, "a mint has no previousOutRef");
      need(outRefOk(e.seedOutRef), "a mint needs the seed output reference");
    } else {
      need(outRefOk(e.previousOutRef), "a checkpoint needs the previous output reference");
      need(!("seedOutRef" in e), "only a mint carries a seedOutRef");
    }
    need(typeof e.data === "object" && e.data !== null && textOk(e.data[PARTICIPANT_KEY[e.nextStage]]) && e.participantId === e.data[PARTICIPANT_KEY[e.nextStage]], "participantId must equal the stage group's own participant id");
  }
  need(typeof e.signerKeyHash === "string" && HEX56.test(e.signerKeyHash), "signerKeyHash must be a 56-hex key hash");
  need(typeof e.eventAt === "string" && INSTANT.test(e.eventAt) && Number.isFinite(Date.parse(e.eventAt)) && new Date(e.eventAt).toISOString() === e.eventAt, "eventAt must be an ISO 8601 UTC instant with milliseconds");
  need(e.declarationVersion === DECLARATION_VERSION, 'declarationVersion must be "2.0"');
  if (!Array.isArray(e.evidenceCommitments) || e.evidenceCommitments.length > MAX_EVIDENCE_COMMITMENTS) out.push(`at most ${MAX_EVIDENCE_COMMITMENTS} evidence commitments per checkpoint`);
  else e.evidenceCommitments.forEach((c, k) => {
    need(textOk(c?.kind), `evidenceCommitments[${k}].kind must be 1 to 96 bytes`);
    need(c?.digestAlgorithm === "SHA-256", `evidenceCommitments[${k}].digestAlgorithm must be SHA-256`);
    need(typeof c?.digestHex === "string" && HEX64.test(c.digestHex), `evidenceCommitments[${k}].digestHex must be 64 lowercase hex characters`);
    need(c?.documentRef === undefined || textOk(c.documentRef), `evidenceCommitments[${k}].documentRef must be 1 to 96 bytes when present`);
  });
  return out;
}

// ---- digest ----------------------------------------------------------------------------------------------

/** The canonical JSON text of an envelope (what the payload store keeps). */
export const envelopeCanonical = (e: CheckpointEnvelopeV2): string => canonicalize(e);

/** The 64-hex digest that goes into the datum's checkpoint_digests. Validates the envelope first. */
export async function checkpointDigest(e: CheckpointEnvelopeV2): Promise<string> {
  const problems = envelopeProblems(e);
  if (problems.length) throw new Error(`invalid checkpoint envelope: ${problems.join("; ")}`);
  return digestOfCanonical(envelopeCanonical(e));
}

// ---- verification against the chain ------------------------------------------------------------------------

export type VerifyInput = {
  /** null when the payload could not be fetched */
  envelope: CheckpointEnvelopeV2 | null;
  /** 0 for the mint, 1 to 4 for the checkpoints */
  checkpointIndex: number;
  /** the datum created by THIS checkpoint's transaction */
  datumAfter: LotDatumV2;
  policyId: string;
  /** what the transaction really spent (null for the mint) */
  previousOutRef: OutRef | null;
  /** what the mint really consumed (the mint only) */
  seedOutRef?: OutRef;
};
export type PayloadStatus = "verified" | "unavailable" | "mismatch";

/**
 * Compares a stored envelope with the chain: its digest is the one in the datum, it names the same asset, lot,
 * stage, role and signer, its `data` equals the datum's group field for field, and it names the outputs the
 * transaction really spent. A payload that does not match is never shown as verified.
 */
export async function verifyCheckpointPayload(i: VerifyInput): Promise<{ status: PayloadStatus; problems: string[] }> {
  if (!i.envelope) return { status: "unavailable", problems: ["the public payload could not be retrieved"] };
  const e = i.envelope;
  const problems: string[] = [];
  const need = (ok: boolean, m: string) => { if (!ok) problems.push(m); };
  const d = i.datumAfter;
  const stage = STAGES[i.checkpointIndex];
  if (!stage) return { status: "mismatch", problems: [`checkpoint index ${i.checkpointIndex} is not a stage`] };
  problems.push(...envelopeProblems(e));
  need(d.stage === stage, `the datum is at ${d.stage}, expected ${stage}`);
  need(d.checkpointDigests.length === i.checkpointIndex + 1, "the datum does not carry the expected number of digests");
  try {
    const digest = await checkpointDigest(e);
    need(digest === d.checkpointDigests[i.checkpointIndex], "the payload's digest is not the digest recorded on chain");
  } catch { /* envelopeProblems already says why */ }
  need(e.assetId === i.policyId + d.lotName, "the payload names a different asset");
  need(e.lotId === d.lotId, "the payload names a different lot id");
  need(e.nextStage === stage, "the payload is for a different stage");
  need(e.signerKeyHash === d.holder, "the payload's signer is not the key recorded as holder on chain");
  const group = groupOf(d, stage);
  if (!group) problems.push("the datum has no group for this stage");
  else {
    try { need(canonicalize(groupToWire(stage, group)) === canonicalize(e.data), "the payload's data differs from the group on chain"); }
    catch (err) { problems.push(`the on-chain group is malformed: ${(err as Error).message}`); }
  }
  if (i.checkpointIndex === 0) {
    need(e.previousOutRef === null, "a mint payload must not name a previous output");
    need(!!i.seedOutRef && !!e.seedOutRef && e.seedOutRef.txHash === i.seedOutRef.txHash && e.seedOutRef.outputIndex === i.seedOutRef.outputIndex, "the payload's seed output is not the one the mint consumed");
  } else {
    need(!!i.previousOutRef && !!e.previousOutRef && e.previousOutRef.txHash === i.previousOutRef.txHash && e.previousOutRef.outputIndex === i.previousOutRef.outputIndex, "the payload's previous output is not the one the checkpoint spent");
  }
  return { status: problems.length ? "mismatch" : "verified", problems };
}

/** The role's display name for a stage (used by the UI). */
export const roleNameOf = (s: Stage): Role => ROLE_OF_STAGE[s];
