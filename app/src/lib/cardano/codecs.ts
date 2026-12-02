// Plutus Data codecs for the LotTracker contract (contracts/cardano/lib/teatrail/types.ak).
// Pure: no network, no files. The on-chain schema is the source of truth; this file only
// mirrors it. Do NOT change field order or constructor indexes without changing types.ak.
//
//   LotDatum     = Constr 0 [lot_name, estate, region, grade, weight_kg, harvest_date,
//                            stage, holder, note, sale]
//   Stage        = Constr 0..4 []   (Harvested, Processed, Brokered, Sold, Exported)
//   Option<Sale> = Constr 0 [Sale] (Some) | Constr 1 [] (None)
//   Sale         = Constr 0 [winner, price_lkr, auction_id]
//   MintAction   = Constr 0 [OutputReference]            (CreateLot { seed })
//   OutputRef    = Constr 0 [tx_id bytes, index int]     (Plutus V3 shape)
//   SpendAction  = Constr 0 []                           (Advance)

import { byteString, conStr, conStr0, conStr1, integer, list } from "@meshsdk/core";
import { deserializePlutusData, fromBuilderToPlutusData, fromPlutusDataToJson } from "@meshsdk/core-cst";
import { STAGES, type Stage } from "../types";

export type OutRef = { txHash: string; outputIndex: number };

export type SaleFields = { winner: string; priceLkr: number; auctionId: string };

/** Decoded LotDatum. Text fields are UTF-8; key hashes / lot name are lowercase hex. */
export type LotDatumFields = {
  lotName: string;
  estate: string;
  region: string;
  grade: string;
  weightKg: number;
  harvestDate: number; // POSIX ms
  stage: Stage;
  holder: string;
  note: string;
  sale: SaleFields | null;
};

// ---- off-chain limits (the contract does not enforce these; the schema is unchanged) ----
export const LIMITS = {
  maxRegionBytes: 64,
  maxGradeBytes: 64,
  maxNoteBytes: 256,
  maxWeightKg: 1_000_000,
  minHarvestDateMs: Date.UTC(2000, 0, 1),
  maxHarvestDateMs: Date.UTC(2100, 0, 1),
} as const;

const HEX = /^([0-9a-f]{2})*$/;
const HEX56 = /^[0-9a-f]{56}$/;
const HEX64 = /^[0-9a-f]{64}$/;

export const utf8Hex = (s: string) => Buffer.from(s, "utf8").toString("hex");
const hexUtf8 = (h: string) => Buffer.from(h, "hex").toString("utf8");
const byteLen = (s: string) => Buffer.byteLength(s, "utf8");

function checkText(name: string, s: string, maxBytes: number, allowEmpty = false) {
  if (typeof s !== "string") throw new Error(`${name} must be a string`);
  if (!allowEmpty && s.trim().length === 0) throw new Error(`${name} must not be empty`);
  if (byteLen(s) > maxBytes) throw new Error(`${name} is ${byteLen(s)} bytes; the limit is ${maxBytes}`);
  // control characters would make the passport unreadable in explorers
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) throw new Error(`${name} contains control characters`);
}

/** Validates the fields of a *new* lot (Harvested, holder == estate, no sale). Throws a readable error. */
export function validateNewLot(d: LotDatumFields): void {
  if (!HEX64.test(d.lotName)) throw new Error("lotName must be 64 lowercase hex characters (blake2b-256 of the seed)");
  if (!HEX56.test(d.estate)) throw new Error("estate must be a 56-hex-character payment key hash");
  if (!HEX56.test(d.holder)) throw new Error("holder must be a 56-hex-character payment key hash");
  if (d.stage !== "Harvested") throw new Error(`a new lot must start as Harvested, got ${d.stage}`);
  if (d.holder !== d.estate) throw new Error("a new lot must be held by its estate");
  if (d.sale !== null) throw new Error("a new lot must not carry a sale");
  checkText("region", d.region, LIMITS.maxRegionBytes);
  checkText("grade", d.grade, LIMITS.maxGradeBytes);
  checkText("note", d.note, LIMITS.maxNoteBytes, true);
  if (!Number.isSafeInteger(d.weightKg) || d.weightKg < 1 || d.weightKg > LIMITS.maxWeightKg)
    throw new Error(`weightKg must be a whole number between 1 and ${LIMITS.maxWeightKg}`);
  if (
    !Number.isSafeInteger(d.harvestDate) ||
    d.harvestDate < LIMITS.minHarvestDateMs ||
    d.harvestDate > LIMITS.maxHarvestDateMs
  )
    throw new Error("harvestDate must be a POSIX timestamp in milliseconds between 2000 and 2100");
}

// ---- encoding --------------------------------------------------------------------------

export function stageData(stage: Stage) {
  const i = STAGES.indexOf(stage);
  if (i < 0) throw new Error(`unknown stage ${stage}`);
  return conStr(i, []);
}

function saleData(sale: SaleFields | null) {
  if (sale === null) return conStr1([]);
  if (!Number.isSafeInteger(sale.priceLkr) || sale.priceLkr <= 0) throw new Error("sale.priceLkr must be a positive integer");
  return conStr0([conStr0([byteString(utf8Hex(sale.winner)), integer(sale.priceLkr), byteString(utf8Hex(sale.auctionId))])]);
}

/** Builder-format Plutus Data (JSON flavour) for a LotDatum. Does not apply the new-lot rules. */
export function lotDatumData(d: LotDatumFields) {
  return conStr0([
    byteString(d.lotName),
    byteString(d.estate),
    byteString(utf8Hex(d.region)),
    byteString(utf8Hex(d.grade)),
    integer(d.weightKg),
    integer(d.harvestDate),
    stageData(d.stage),
    byteString(d.holder),
    byteString(utf8Hex(d.note)),
    saleData(d.sale),
  ]);
}

/** Datum CBOR hex, exactly what goes on chain as the inline datum. */
export function lotDatumCbor(d: LotDatumFields): string {
  return fromBuilderToPlutusData({ type: "JSON", content: lotDatumData(d) }).toCbor();
}

/** CBOR hex of any builder-format Plutus Data (redeemers, datums). */
export function dataToCbor(content: object): string {
  return fromBuilderToPlutusData({ type: "JSON", content }).toCbor();
}

/** `MintAction::CreateLot { seed }`. */
export function createLotRedeemer(seed: OutRef) {
  if (!HEX64.test(seed.txHash)) throw new Error("seed txHash must be 64 lowercase hex characters");
  if (!Number.isSafeInteger(seed.outputIndex) || seed.outputIndex < 0) throw new Error("seed outputIndex must be a non-negative integer");
  return conStr0([conStr0([byteString(seed.txHash), integer(seed.outputIndex)])]);
}

/** `SpendAction::Advance` (used from D4). */
export const advanceRedeemer = () => conStr0([]);

// ---- decoding --------------------------------------------------------------------------

type J = { constructor: bigint; fields: J[] } | { bytes: string } | { int: bigint } | { list: J[] } | { map: unknown };

function asConstr(j: J, what: string): { constructor: number; fields: J[] } {
  if (!j || typeof j !== "object" || !("constructor" in j) || !("fields" in j) || typeof (j as any).constructor === "function")
    throw new Error(`${what}: expected a constructor`);
  return { constructor: Number((j as any).constructor), fields: (j as any).fields as J[] };
}
function asBytes(j: J, what: string): string {
  if (!j || typeof j !== "object" || !("bytes" in j) || typeof j.bytes !== "string" || !HEX.test(j.bytes))
    throw new Error(`${what}: expected bytes`);
  return j.bytes.toLowerCase();
}
function asInt(j: J, what: string): number {
  if (!j || typeof j !== "object" || !("int" in j)) throw new Error(`${what}: expected an integer`);
  const n = BigInt((j as any).int);
  if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error(`${what}: integer too large`);
  return Number(n);
}

/**
 * Decodes an inline-datum CBOR hex into LotDatumFields. Strict: any deviation from the
 * schema throws, so a caller never mistakes a foreign datum for a lot passport.
 */
export function decodeLotDatum(cborHex: string): LotDatumFields {
  const root = asConstr(fromPlutusDataToJson(deserializePlutusData(cborHex)) as unknown as J, "LotDatum");
  if (root.constructor !== 0 || root.fields.length !== 10)
    throw new Error(`LotDatum: expected Constr 0 with 10 fields, got Constr ${root.constructor} with ${root.fields.length}`);
  const f = root.fields;
  const stageC = asConstr(f[6], "stage");
  if (stageC.fields.length !== 0 || stageC.constructor < 0 || stageC.constructor >= STAGES.length)
    throw new Error(`stage: invalid constructor ${stageC.constructor}`);
  const saleC = asConstr(f[9], "sale");
  let sale: SaleFields | null = null;
  if (saleC.constructor === 0) {
    if (saleC.fields.length !== 1) throw new Error("sale: Some needs one field");
    const s = asConstr(saleC.fields[0], "Sale");
    if (s.constructor !== 0 || s.fields.length !== 3) throw new Error("Sale: expected Constr 0 with 3 fields");
    sale = {
      winner: hexUtf8(asBytes(s.fields[0], "sale.winner")),
      priceLkr: asInt(s.fields[1], "sale.price_lkr"),
      auctionId: hexUtf8(asBytes(s.fields[2], "sale.auction_id")),
    };
  } else if (saleC.constructor !== 1 || saleC.fields.length !== 0) {
    throw new Error(`sale: invalid Option constructor ${saleC.constructor}`);
  }
  return {
    lotName: asBytes(f[0], "lot_name"),
    estate: asBytes(f[1], "estate"),
    region: hexUtf8(asBytes(f[2], "region")),
    grade: hexUtf8(asBytes(f[3], "grade")),
    weightKg: asInt(f[4], "weight_kg"),
    harvestDate: asInt(f[5], "harvest_date"),
    stage: STAGES[stageC.constructor],
    holder: asBytes(f[7], "holder"),
    note: hexUtf8(asBytes(f[8], "note")),
    sale,
  };
}

/** Structural equality of two datum field sets (used to compare chain data with what we intended). */
export function sameDatum(a: LotDatumFields, b: LotDatumFields): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// re-exported for convenience in tests
export { list };
