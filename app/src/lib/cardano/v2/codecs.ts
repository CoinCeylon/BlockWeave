// Plutus Data codec for the v2 LotTracker datum (contracts/cardano/lib/teatrail/types.ak, schema v2).
// Pure: no network, no files. The Aiken types are the source of truth; this file mirrors them, and
// app/tests/cardano/codecsV2.test.ts decodes Aiken's OWN serialisation of the fixture datums to prove it.
// Do NOT change field order or constructor indexes without changing types.ak (and the pinned parity tests).
//
//   LotDatum     = Constr 0 [schema_version, lot_name, lot_id, estate, stage, holder, origin,
//                            processing, brokerage, sale, export, checkpoint_digests]
//   Stage        = Constr 0..4 []   (Harvested, Processed, Brokered, Sold, Exported)
//   Option<T>    = Constr 0 [T] (Some) | Constr 1 [] (None)
//   SaleSource   = Constr 0 [] Midnight | Constr 1 [] DemoManual
//   PackagingType= Constr 0 [] RetailPackets | Constr 1 [] Bulk
//   Origin / Processing / Brokerage / Sale / Export = Constr 0 [fields in the order of the tables below]
//   checkpoint_digests = list of 32-byte ByteArrays
//
// v2 is a different script from v1: nothing here decodes a v1 datum (a v1 datum fails the shape check).

import { byteString, conStr, integer, list } from "@meshsdk/core";
import { deserializePlutusData, fromBuilderToPlutusData, fromPlutusDataToJson } from "@meshsdk/core-cst";
import { STAGES, type Stage } from "../../types";
import { utf8Hex } from "../codecs";
import type { BrokerageV2, ExportV2, LotDatumV2, OriginV2, PackagingType, ProcessingV2, SaleSource, SaleV2 } from "./types";

// ---- limits and units (spec section 4; mirrored from rules.ak) -------------------------------------

export const SCHEMA_VERSION = 2;
/** identifiers and reference strings: at most 96 UTF-8 bytes */
export const MAX_TEXT_BYTES = 96;
/** weights and money are capped at 10^15 integer units */
export const MAX_QUANTITY = 10n ** 15n;
export const HASH_BYTES = 32;
/** price x quantity / 1000 at the caps: 10^15 x 10^15 / 1000 */
export const MAX_TOTAL_MINOR = 10n ** 30n;
export const DAY_MS = 86_400_000n;

const HEX56 = /^[0-9a-f]{56}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX = /^([0-9a-f]{2})*$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** "YYYY-MM-DD" (a real calendar date) to the UTC day number (days since 1970-01-01). */
export function dayNumberFromDate(date: string): bigint {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`"${date}" is not a YYYY-MM-DD date`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== date) throw new Error(`"${date}" is not a real calendar date`);
  return BigInt(Math.floor(ms / 86_400_000));
}

/** The UTC day number back to "YYYY-MM-DD". */
export function dateFromDayNumber(day: bigint): string {
  if (day < 0n || day > 3_000_000n) throw new Error(`day number ${day} is out of range`);
  return new Date(Number(day) * 86_400_000).toISOString().slice(0, 10);
}

/** The UTC day number that contains a millisecond timestamp (what the contract compares at export). */
export const dayOfMs = (ms: bigint): bigint => ms / DAY_MS;

/** Whole kilograms to grams. */
export const gramsFromKg = (kg: number | bigint): bigint => {
  if (typeof kg === "number" && !Number.isSafeInteger(kg)) throw new Error("kilograms must be a whole number");
  return BigInt(kg) * 1000n;
};

/** Spec section 4: half-up to the nearest minor unit. Same formula as rules.total_sale_minor. */
export const totalSaleMinor = (priceMinorPerKg: bigint, quantityG: bigint): bigint => (priceMinorPerKg * quantityG + 500n) / 1000n;

// ---- the group tables: ORDER IS THE ON-CHAIN ORDER -------------------------------------------------

type Kind = "text" | "int" | "hex" | "optText" | "source" | "packaging";
type Table<T> = ReadonlyArray<readonly [keyof T & string, Kind]>;

const ORIGIN: Table<OriginV2> = [
  ["estateId", "text"], ["estateName", "text"], ["teaLandRegistrationNo", "text"], ["teaRegion", "text"],
  ["harvestBatchNo", "text"], ["harvestDay", "int"], ["greenLeafWeightG", "int"], ["intendedFactoryId", "text"],
];
const PROCESSING: Table<ProcessingV2> = [
  ["factoryId", "text"], ["factoryRegistrationNo", "text"], ["leafReceivedDay", "int"], ["receivedGreenLeafWeightG", "int"],
  ["rejectedLeafWeightG", "int"], ["manufacturingBatchNo", "text"], ["manufacturingDay", "int"], ["teaType", "text"],
  ["manufacturingMethod", "text"], ["teaGrade", "text"], ["madeTeaWeightG", "int"], ["factoryInvoiceNo", "text"],
  ["sellingMark", "text"], ["packageCount", "int"], ["dispatchNetWeightG", "int"],
];
const BROKERAGE: Table<BrokerageV2> = [
  ["brokerId", "text"], ["brokerRegistrationNo", "text"], ["brokerCode", "text"], ["receivedDay", "int"], ["receivedWeightG", "int"],
  ["receivedPackageCount", "int"], ["sampleWeightG", "int"], ["auctionSaleNo", "text"], ["auctionLotNo", "text"],
  ["auctionQuantityG", "int"], ["scheduledAuctionDay", "int"],
];
const SALE: Table<SaleV2> = [
  ["auctioneerId", "text"], ["saleAttemptId", "text"], ["source", "source"], ["midnightAuctionId", "optText"],
  ["midnightResultRef", "optText"], ["winnerId", "text"], ["winningPriceMinorPerKg", "int"], ["soldQuantityG", "int"],
  ["totalSaleMinor", "int"], ["finalizedAtMs", "int"], ["saleConfirmationNo", "text"],
];
const EXPORT: Table<ExportV2> = [
  ["exporterId", "text"], ["exporterRegistrationNo", "text"], ["receivedDay", "int"], ["receivedWeightG", "int"],
  ["finalProductBatchNo", "text"], ["packagingType", "packaging"], ["destinationCountry", "text"], ["exportedWeightG", "int"],
  ["shipmentDay", "int"], ["shipmentCommitment", "hex"], ["authorizationCommitment", "hex"], ["cusdecCommitment", "hex"],
];

const SOURCES: SaleSource[] = ["midnight", "demo-manual"]; // Midnight = 0, DemoManual = 1
const PACKAGING: PackagingType[] = ["RetailPackets", "Bulk"]; // RetailPackets = 0, Bulk = 1

// ---- validation: problems a SINGLE datum has by itself --------------------------------------------
// Mirrors the group rules in rules.ak that need only that group. Rules that compare groups (received equals
// declared, broker receipt equals dispatch, ...) belong to the transition builder, not to a codec.

export class DatumV2Error extends Error {
  constructor(readonly problems: string[]) { super(problems.join("; ")); }
}

const byteLen = (s: string) => Buffer.byteLength(s, "utf8");

function textProblems(name: string, s: unknown, out: string[]) {
  if (typeof s !== "string") { out.push(`${name} must be text`); return; }
  const n = byteLen(s);
  if (n === 0) out.push(`${name} must not be empty`);
  else if (n > MAX_TEXT_BYTES) out.push(`${name} is ${n} bytes; the limit is ${MAX_TEXT_BYTES}`);
  if (CONTROL.test(s)) out.push(`${name} contains control characters`);
  if (s !== s.normalize("NFC")) out.push(`${name} must be NFC-normalised`);
}
function intProblem(name: string, v: unknown, out: string[], min: bigint, max: bigint = MAX_QUANTITY) {
  if (typeof v !== "bigint") out.push(`${name} must be a whole number`);
  else if (v < min || v > max) out.push(`${name} must be between ${min} and ${max}`);
}
const hexProblem = (name: string, v: unknown, re: RegExp, what: string, out: string[]) => {
  if (typeof v !== "string" || !re.test(v)) out.push(`${name} must be ${what} (lowercase hex)`);
};

function checkTextAndInts<T extends object>(prefix: string, table: Table<T>, g: T, out: string[]) {
  for (const [key, kind] of table) {
    const v = (g as Record<string, unknown>)[key];
    const name = `${prefix}.${key}`;
    if (kind === "text") textProblems(name, v, out);
    else if (kind === "optText" && v !== null) textProblems(name, v, out);
    else if (kind === "int") intProblem(name, v, out, 0n, key === "totalSaleMinor" ? MAX_TOTAL_MINOR : MAX_QUANTITY);
  }
}

/** Every problem a single v2 datum has by itself; empty means it is well formed. */
export function datumV2Problems(d: LotDatumV2): string[] {
  const out: string[] = [];
  if (d.schemaVersion !== SCHEMA_VERSION) out.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  hexProblem("lotName", d.lotName, HEX64, "64 hex characters", out);
  textProblems("lotId", d.lotId, out);
  hexProblem("estate", d.estate, HEX56, "a 56-hex-character key hash", out);
  hexProblem("holder", d.holder, HEX56, "a 56-hex-character key hash", out);
  const idx = STAGES.indexOf(d.stage);
  if (idx < 0) { out.push(`unknown stage ${String(d.stage)}`); return out; }

  // groups after origin exist exactly from their stage on
  const groups: [string, unknown, number][] = [["processing", d.processing, 1], ["brokerage", d.brokerage, 2], ["sale", d.sale, 3], ["export", d.export, 4]];
  for (const [name, g, from] of groups) {
    if (idx >= from && g === null) out.push(`${name} is required at ${d.stage}`);
    if (idx < from && g !== null) out.push(`${name} must be empty at ${d.stage}`);
  }
  if (!Array.isArray(d.checkpointDigests) || d.checkpointDigests.length !== idx + 1) out.push(`${d.stage} carries exactly ${idx + 1} checkpoint digests`);
  else d.checkpointDigests.forEach((h, i) => hexProblem(`checkpointDigests[${i}]`, h, HEX64, "a 64-hex-character SHA-256", out));

  const o = d.origin;
  checkTextAndInts("origin", ORIGIN, o, out);
  intProblem("origin.harvestDay", o.harvestDay, out, 1n);
  intProblem("origin.greenLeafWeightG", o.greenLeafWeightG, out, 1n);

  const p = d.processing;
  if (p) {
    checkTextAndInts("processing", PROCESSING, p, out);
    if (p.leafReceivedDay > p.manufacturingDay) out.push("processing.manufacturingDay is before leafReceivedDay");
    intProblem("processing.madeTeaWeightG", p.madeTeaWeightG, out, 1n);
    intProblem("processing.packageCount", p.packageCount, out, 1n);
    if (p.madeTeaWeightG > p.receivedGreenLeafWeightG - p.rejectedLeafWeightG) out.push("processing.madeTeaWeightG exceeds the accepted green leaf (received minus rejected)");
    if (p.dispatchNetWeightG !== p.madeTeaWeightG) out.push("processing.dispatchNetWeightG must equal madeTeaWeightG");
  }
  const b = d.brokerage;
  if (b) {
    checkTextAndInts("brokerage", BROKERAGE, b, out);
    if (b.sampleWeightG >= b.receivedWeightG) out.push("brokerage.sampleWeightG must be below receivedWeightG");
    if (b.auctionQuantityG !== b.receivedWeightG - b.sampleWeightG) out.push("brokerage.auctionQuantityG must equal receivedWeightG minus sampleWeightG");
    if (b.scheduledAuctionDay < b.receivedDay) out.push("brokerage.scheduledAuctionDay is before receivedDay");
  }
  const s = d.sale;
  if (s) {
    checkTextAndInts("sale", SALE, s, out);
    intProblem("sale.winningPriceMinorPerKg", s.winningPriceMinorPerKg, out, 1n);
    intProblem("sale.soldQuantityG", s.soldQuantityG, out, 1n);
    intProblem("sale.finalizedAtMs", s.finalizedAtMs, out, 1n);
    if (!SOURCES.includes(s.source)) out.push(`sale.source must be one of ${SOURCES.join(", ")}`);
    else if (s.source === "demo-manual" && (s.midnightAuctionId !== null || s.midnightResultRef !== null))
      out.push("a demo-manual sale must not carry Midnight references");
    else if (s.source === "midnight" && (s.midnightAuctionId === null || s.midnightResultRef === null))
      out.push("a Midnight sale needs both midnightAuctionId and midnightResultRef");
    if (typeof s.winningPriceMinorPerKg === "bigint" && typeof s.soldQuantityG === "bigint" && s.totalSaleMinor !== totalSaleMinor(s.winningPriceMinorPerKg, s.soldQuantityG))
      out.push("sale.totalSaleMinor must equal (price x quantity + 500) / 1000");
  }
  const e = d.export;
  if (e) {
    checkTextAndInts("export", EXPORT, e, out);
    if (!PACKAGING.includes(e.packagingType)) out.push(`export.packagingType must be one of ${PACKAGING.join(", ")}`);
    if (typeof e.destinationCountry !== "string" || !/^[A-Z]{2}$/.test(e.destinationCountry)) out.push("export.destinationCountry must be an ISO 3166-1 alpha-2 code such as DE");
    if (e.exportedWeightG !== e.receivedWeightG) out.push("export.exportedWeightG must equal receivedWeightG");
    if (e.shipmentDay < e.receivedDay) out.push("export.shipmentDay is before receivedDay");
    for (const k of ["shipmentCommitment", "authorizationCommitment", "cusdecCommitment"] as const) hexProblem(`export.${k}`, e[k], HEX64, "a 64-hex-character SHA-256", out);
  }
  return out;
}

/** Throws DatumV2Error listing every problem, or returns. */
export function assertDatumV2(d: LotDatumV2): void {
  const p = datumV2Problems(d);
  if (p.length) throw new DatumV2Error(p);
}

// ---- encoding ------------------------------------------------------------------------------------

function enc(kind: Kind, v: unknown, what: string) {
  switch (kind) {
    case "text": return byteString(utf8Hex(String(v)));
    case "hex": return byteString(String(v));
    case "int":
      if (typeof v !== "bigint") throw new Error(`${what}: expected a bigint`);
      return integer(v);
    case "optText": return v === null ? conStr(1, []) : conStr(0, [byteString(utf8Hex(String(v)))]);
    case "source": {
      const i = SOURCES.indexOf(v as SaleSource);
      if (i < 0) throw new Error(`${what}: unknown sale source ${String(v)}`);
      return conStr(i, []);
    }
    case "packaging": {
      const i = PACKAGING.indexOf(v as PackagingType);
      if (i < 0) throw new Error(`${what}: unknown packaging type ${String(v)}`);
      return conStr(i, []);
    }
  }
}
const encGroup = <T extends object>(name: string, table: Table<T>, g: T) =>
  conStr(0, table.map(([key, kind]) => enc(kind, (g as Record<string, unknown>)[key], `${name}.${key}`)));
const encOpt = (x: ReturnType<typeof conStr> | null) => (x === null ? conStr(1, []) : conStr(0, [x]));

/**
 * Builder-format Plutus Data (JSON flavour) for a v2 LotDatum. By default the datum must be well formed
 * (see datumV2Problems); pass { unchecked: true } to encode anything encodable (negative tests only).
 */
export function lotDatumV2Data(d: LotDatumV2, opts: { unchecked?: boolean } = {}) {
  if (!opts.unchecked) assertDatumV2(d);
  const stage = STAGES.indexOf(d.stage);
  if (stage < 0) throw new Error(`unknown stage ${String(d.stage)}`);
  return conStr(0, [
    integer(d.schemaVersion),
    byteString(d.lotName),
    byteString(utf8Hex(d.lotId)),
    byteString(d.estate),
    conStr(stage, []),
    byteString(d.holder),
    encGroup("origin", ORIGIN, d.origin),
    encOpt(d.processing ? encGroup("processing", PROCESSING, d.processing) : null),
    encOpt(d.brokerage ? encGroup("brokerage", BROKERAGE, d.brokerage) : null),
    encOpt(d.sale ? encGroup("sale", SALE, d.sale) : null),
    encOpt(d.export ? encGroup("export", EXPORT, d.export) : null),
    list(d.checkpointDigests.map((h) => byteString(h))),
  ]);
}

/** Datum CBOR hex, exactly what goes on chain as the inline datum. */
export function lotDatumV2Cbor(d: LotDatumV2, opts: { unchecked?: boolean } = {}): string {
  return fromBuilderToPlutusData({ type: "JSON", content: lotDatumV2Data(d, opts) }).toCbor();
}

// ---- decoding ------------------------------------------------------------------------------------

type J = { constructor: bigint; fields: J[] } | { bytes: string } | { int: bigint } | { list: J[] } | { map: unknown };

function asConstr(j: J, what: string): { constructor: number; fields: J[] } {
  if (!j || typeof j !== "object" || !("constructor" in j) || !("fields" in j) || typeof (j as any).constructor === "function")
    throw new Error(`${what}: expected a constructor`);
  return { constructor: Number((j as any).constructor), fields: (j as any).fields as J[] };
}
function asBytes(j: J, what: string): string {
  if (!j || typeof j !== "object" || !("bytes" in j) || typeof j.bytes !== "string" || !HEX.test(j.bytes.toLowerCase())) throw new Error(`${what}: expected bytes`);
  return j.bytes.toLowerCase();
}
function asInt(j: J, what: string): bigint {
  if (!j || typeof j !== "object" || !("int" in j)) throw new Error(`${what}: expected an integer`);
  return BigInt((j as any).int);
}
function asList(j: J, what: string): J[] {
  if (!j || typeof j !== "object" || !("list" in j) || !Array.isArray((j as any).list)) throw new Error(`${what}: expected a list`);
  return (j as any).list as J[];
}
const utf8 = new TextDecoder("utf-8", { fatal: true });
function hexUtf8(h: string, what: string): string {
  try { return utf8.decode(Buffer.from(h, "hex")); } catch { throw new Error(`${what}: not valid UTF-8`); }
}
function enumIndex(j: J, what: string, count: number): number {
  const c = asConstr(j, what);
  if (c.fields.length !== 0 || c.constructor < 0 || c.constructor >= count) throw new Error(`${what}: invalid constructor ${c.constructor}`);
  return c.constructor;
}

function dec(kind: Kind, j: J, what: string): unknown {
  switch (kind) {
    case "text": return hexUtf8(asBytes(j, what), what);
    case "hex": return asBytes(j, what);
    case "int": return asInt(j, what);
    case "optText": {
      const c = asConstr(j, what);
      if (c.constructor === 1 && c.fields.length === 0) return null;
      if (c.constructor === 0 && c.fields.length === 1) return hexUtf8(asBytes(c.fields[0], what), what);
      throw new Error(`${what}: invalid Option constructor ${c.constructor}`);
    }
    case "source": return SOURCES[enumIndex(j, what, SOURCES.length)];
    case "packaging": return PACKAGING[enumIndex(j, what, PACKAGING.length)];
  }
}
function decGroup<T>(name: string, table: Table<T & object>, j: J): T {
  const c = asConstr(j, name);
  if (c.constructor !== 0 || c.fields.length !== table.length)
    throw new Error(`${name}: expected Constr 0 with ${table.length} fields, got Constr ${c.constructor} with ${c.fields.length}`);
  const out: Record<string, unknown> = {};
  table.forEach(([key, kind], i) => { out[key] = dec(kind, c.fields[i], `${name}.${key}`); });
  return out as T;
}
function decOpt<T>(name: string, table: Table<T & object>, j: J): T | null {
  const c = asConstr(j, name);
  if (c.constructor === 1 && c.fields.length === 0) return null;
  if (c.constructor === 0 && c.fields.length === 1) return decGroup<T>(name, table, c.fields[0]);
  throw new Error(`${name}: invalid Option constructor ${c.constructor}`);
}

/**
 * Decodes an inline-datum CBOR hex into LotDatumV2. Strict about SHAPE (constructors, field counts, byte and
 * integer types, UTF-8): any deviation throws, so a caller never mistakes a foreign or v1 datum for a v2
 * passport. It does not judge the VALUES: the chain is the authority, and datumV2Problems says what is wrong.
 */
export function decodeLotDatumV2(cborHex: string): LotDatumV2 {
  const root = asConstr(fromPlutusDataToJson(deserializePlutusData(cborHex)) as unknown as J, "LotDatum");
  if (root.constructor !== 0 || root.fields.length !== 12)
    throw new Error(`LotDatum v2: expected Constr 0 with 12 fields, got Constr ${root.constructor} with ${root.fields.length}`);
  const f = root.fields;
  const version = asInt(f[0], "schema_version");
  if (version !== BigInt(SCHEMA_VERSION)) throw new Error(`LotDatum: schema_version is ${version}, this codec reads ${SCHEMA_VERSION}`);
  const stage = STAGES[enumIndex(f[4], "stage", STAGES.length)] as Stage;
  return {
    schemaVersion: SCHEMA_VERSION,
    lotName: asBytes(f[1], "lot_name"),
    lotId: hexUtf8(asBytes(f[2], "lot_id"), "lot_id"),
    estate: asBytes(f[3], "estate"),
    stage,
    holder: asBytes(f[5], "holder"),
    origin: decGroup<OriginV2>("origin", ORIGIN, f[6]),
    processing: decOpt<ProcessingV2>("processing", PROCESSING, f[7]),
    brokerage: decOpt<BrokerageV2>("brokerage", BROKERAGE, f[8]),
    sale: decOpt<SaleV2>("sale", SALE, f[9]),
    export: decOpt<ExportV2>("export", EXPORT, f[10]),
    checkpointDigests: asList(f[11], "checkpoint_digests").map((h, i) => asBytes(h, `checkpoint_digests[${i}]`)),
  };
}

/** Structural equality of two v2 datums (bigint-safe). */
export function sameDatumV2(a: LotDatumV2, b: LotDatumV2): boolean {
  const s = (d: LotDatumV2) => JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
  return s(a) === s(b);
}
