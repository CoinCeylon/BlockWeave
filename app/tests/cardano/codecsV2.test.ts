// Schema v2 codec: parity with Aiken's own bytes, round trips at the integer caps, strict decoding, and
// every way a single datum can be malformed. The decisive test is the first group: the codec must decode
// the CBOR that AIKEN produced for its own fixtures (pinned in parity_test.ak) to the same fields.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { byteString, conStr, integer } from "@meshsdk/core";
import { lotDatumCbor } from "../../src/lib/cardano/codecs";
import {
  DatumV2Error, MAX_QUANTITY, MAX_TOTAL_MINOR, assertDatumV2, dateFromDayNumber, dayNumberFromDate, dayOfMs, datumV2Problems,
  decodeLotDatumV2, gramsFromKg, lotDatumV2Cbor, lotDatumV2Data, sameDatumV2, totalSaleMinor,
} from "../../src/lib/cardano/v2/codecs";
import type { LotDatumV2 } from "../../src/lib/cardano/v2/types";
import { ALL, bulkExported, exported, harvested, midnightSold, processed, sold, brokered, KEYS } from "./v2Fixtures";
import { dataToCbor } from "../../src/lib/cardano/codecs";
import { fromBuilderToPlutusData } from "@meshsdk/core-cst";

const aiken: Record<string, string> = JSON.parse(fs.readFileSync(path.resolve(__dirname, "fixtures/aiken-v2-datums.json"), "utf8"));

// ---- parity with Aiken ---------------------------------------------------------------------------

test("the pinned CBOR in the JSON fixture is the same hex that parity_test.ak pins in Aiken", () => {
  const ak = fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/lib/teatrail/parity_test.ak"), "utf8");
  const pinned = new Map<string, string>();
  for (const m of ak.matchAll(/const (\w+)_cbor: ByteArray =\s*#"([0-9a-f]+)"/g)) pinned.set(m[1], m[2]);
  assert.deepEqual([...pinned.keys()].sort(), Object.keys(aiken).sort(), "same set of fixtures");
  for (const [name, hex] of pinned) assert.equal(aiken[name], hex, `${name}: JSON fixture and Aiken pin differ`);
});

for (const [name, make] of Object.entries(ALL)) {
  test(`parity (${name}): the codec decodes Aiken's own CBOR to exactly the TypeScript fixture`, () => {
    assert.ok(sameDatumV2(decodeLotDatumV2(aiken[name]), make()), "decoded fields differ from the fixture");
  });

  test(`parity (${name}): encoding the fixture gives Aiken's bytes`, () => {
    assert.equal(lotDatumV2Cbor(make()), aiken[name]);
  });

  test(`parity (${name}): the fixture is a well-formed datum by the codec's own rules`, () => {
    assert.deepEqual(datumV2Problems(make()), []);
  });
}

// ---- units ----------------------------------------------------------------------------------------

test("day numbers: anchors, round trip, and only real calendar dates", () => {
  assert.equal(dayNumberFromDate("1970-01-01"), 0n);
  assert.equal(dayNumberFromDate("1970-01-02"), 1n);
  assert.equal(dayNumberFromDate("2000-01-01"), 10_957n);
  assert.equal(dayNumberFromDate("2024-02-29"), 19_782n); // leap day
  for (const d of ["2026-11-25", "2026-12-31", "2100-01-01", "1999-12-31"]) assert.equal(dateFromDayNumber(dayNumberFromDate(d)), d);
  for (const bad of ["2026-02-30", "2025-02-29", "2026-13-01", "2026-00-10", "26-11-25", "2026/11/25", "", "2026-11-25T00:00"])
    assert.throws(() => dayNumberFromDate(bad), /date/, bad);
  assert.throws(() => dateFromDayNumber(-1n), /out of range/);
  assert.equal(dayOfMs(86_399_999n), 0n);
  assert.equal(dayOfMs(86_400_000n), 1n);
});

test("grams and the half-up sale total (the same cases as the Aiken tests)", () => {
  assert.equal(gramsFromKg(500), 500_000n);
  assert.throws(() => gramsFromKg(1.5), /whole/);
  assert.equal(totalSaleMinor(125_000n, 110_000n), 13_750_000n); // the spec's example
  assert.equal(totalSaleMinor(1n, 500n), 1n);
  assert.equal(totalSaleMinor(1n, 499n), 0n);
  assert.equal(totalSaleMinor(MAX_QUANTITY, MAX_QUANTITY), 10n ** 27n);
});

// ---- integer caps ---------------------------------------------------------------------------------

test("round trip at the caps: 10^15 weights and a 10^27 sale total survive encoding (beyond 2^53)", () => {
  const cap = MAX_QUANTITY;
  const big: LotDatumV2 = {
    ...exported(),
    origin: { ...exported().origin, greenLeafWeightG: cap },
    processing: { ...exported().processing!, receivedGreenLeafWeightG: cap, madeTeaWeightG: cap, dispatchNetWeightG: cap },
    brokerage: { ...exported().brokerage!, receivedWeightG: cap, auctionQuantityG: cap },
    sale: { ...exported().sale!, winningPriceMinorPerKg: cap, soldQuantityG: cap, totalSaleMinor: totalSaleMinor(cap, cap) },
    export: { ...exported().export!, receivedWeightG: cap, exportedWeightG: cap },
  };
  assert.deepEqual(datumV2Problems(big), []);
  const back = decodeLotDatumV2(lotDatumV2Cbor(big));
  assert.ok(sameDatumV2(back, big));
  assert.equal(back.sale!.totalSaleMinor, 10n ** 27n);
  assert.ok(back.sale!.totalSaleMinor <= MAX_TOTAL_MINOR);
});

// ---- strict decoding --------------------------------------------------------------------------------

const cbor = (content: object) => fromBuilderToPlutusData({ type: "JSON", content }).toCbor();

test("decoding refuses anything that is not a v2 datum", () => {
  const good = lotDatumV2Cbor(harvested());
  // a v1 datum (10 fields)
  const v1 = lotDatumCbor({ lotName: "ab".repeat(32), estate: KEYS.estate, region: "r", grade: "g", weightKg: 1, harvestDate: Date.UTC(2026, 0, 1), stage: "Harvested", holder: KEYS.estate, note: "", sale: null });
  assert.throws(() => decodeLotDatumV2(v1), /12 fields/);
  assert.throws(() => decodeLotDatumV2("d87980"), /12 fields/);
  assert.throws(() => decodeLotDatumV2("00"), /expected a constructor/);
  assert.throws(() => decodeLotDatumV2(good.slice(0, 40)));
  assert.throws(() => decodeLotDatumV2("zz"));
});

test("decoding is strict about every part of the shape", () => {
  const d = harvested();
  const data: any = lotDatumV2Data(d);
  const rebuild = (mut: (f: any[]) => void) => { const c = structuredClone(data); mut(c.fields); return cbor(c); };
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[0] = integer(3); })), /schema_version is 3/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[4] = conStr(9, []); })), /stage: invalid constructor 9/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[4] = conStr(0, [integer(1)]); })), /stage: invalid constructor/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[7] = conStr(2, []); })), /processing: invalid Option constructor 2/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[6].fields.pop(); })), /origin: expected Constr 0 with 8 fields/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[6].fields[5] = byteString("00"); })), /origin.harvestDay: expected an integer/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[6].fields[0] = integer(1); })), /origin.estateId: expected bytes/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[1] = integer(1); })), /lot_name: expected bytes/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[11] = byteString("00"); })), /expected a list/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[2] = byteString("ff"); })), /lot_id: not valid UTF-8/);
  assert.throws(() => decodeLotDatumV2(rebuild((f) => { f[11] = { list: [integer(1)] }; })), /checkpoint_digests\[0\]: expected bytes/);
  // sale source / packaging constructors out of range
  const s: any = lotDatumV2Data(sold());
  const c = structuredClone(s);
  c.fields[9].fields[0].fields[2] = conStr(5, []);
  assert.throws(() => decodeLotDatumV2(cbor(c)), /source: invalid constructor 5/);
  const e: any = lotDatumV2Data(exported());
  const c2 = structuredClone(e);
  c2.fields[10].fields[0].fields[5] = conStr(2, []);
  assert.throws(() => decodeLotDatumV2(cbor(c2)), /packagingType: invalid constructor 2/);
});

// ---- well-formedness (a single datum by itself) --------------------------------------------------------

type Mut = [string, (d: LotDatumV2) => LotDatumV2, RegExp];
const withProc = (f: (p: NonNullable<LotDatumV2["processing"]>) => Partial<NonNullable<LotDatumV2["processing"]>>) => (d: LotDatumV2): LotDatumV2 => ({ ...d, processing: { ...d.processing!, ...f(d.processing!) } });
const withBro = (f: (b: NonNullable<LotDatumV2["brokerage"]>) => Partial<NonNullable<LotDatumV2["brokerage"]>>) => (d: LotDatumV2): LotDatumV2 => ({ ...d, brokerage: { ...d.brokerage!, ...f(d.brokerage!) } });
const withSale = (f: (s: NonNullable<LotDatumV2["sale"]>) => Partial<NonNullable<LotDatumV2["sale"]>>) => (d: LotDatumV2): LotDatumV2 => ({ ...d, sale: { ...d.sale!, ...f(d.sale!) } });
const withExp = (f: (e: NonNullable<LotDatumV2["export"]>) => Partial<NonNullable<LotDatumV2["export"]>>) => (d: LotDatumV2): LotDatumV2 => ({ ...d, export: { ...d.export!, ...f(d.export!) } });

const NEGATIVES: Mut[] = [
  ["wrong schema version", (d) => ({ ...d, schemaVersion: 1 as unknown as 2 }), /schemaVersion must be 2/],
  ["short lot name", (d) => ({ ...d, lotName: "ab" }), /lotName must be 64 hex/],
  ["uppercase lot name", (d) => ({ ...d, lotName: d.lotName.toUpperCase() }), /lotName/],
  ["empty lot id", (d) => ({ ...d, lotId: "" }), /lotId must not be empty/],
  ["estate not a key hash", (d) => ({ ...d, estate: "zz" }), /estate must be a 56-hex/],
  ["holder not a key hash", (d) => ({ ...d, holder: KEYS.estate + "00" }), /holder must be a 56-hex/],
  ["unknown stage", (d) => ({ ...d, stage: "Done" as unknown as LotDatumV2["stage"] }), /unknown stage/],
  ["text over 96 bytes", (d) => ({ ...d, origin: { ...d.origin, estateName: "x".repeat(97) } }), /estateName is 97 bytes/],
  ["multi-byte text over the byte cap", (d) => ({ ...d, origin: { ...d.origin, estateName: "é".repeat(49) } }), /98 bytes/],
  ["empty text field", (d) => ({ ...d, origin: { ...d.origin, teaRegion: "" } }), /teaRegion must not be empty/],
  ["control character", (d) => ({ ...d, origin: { ...d.origin, harvestBatchNo: "HB\u0007" } }), /control characters/],
  ["not NFC", (d) => ({ ...d, origin: { ...d.origin, estateName: "Café" } }), /NFC/],
  ["zero harvest day", (d) => ({ ...d, origin: { ...d.origin, harvestDay: 0n } }), /harvestDay must be between 1/],
  ["zero green leaf weight", (d) => ({ ...d, origin: { ...d.origin, greenLeafWeightG: 0n } }), /greenLeafWeightG must be between 1/],
  ["weight above the cap", (d) => ({ ...d, origin: { ...d.origin, greenLeafWeightG: MAX_QUANTITY + 1n } }), /greenLeafWeightG must be between/],
  ["a number given as a JS number", (d) => ({ ...d, origin: { ...d.origin, greenLeafWeightG: 5 as unknown as bigint } }), /must be a whole number/],
  ["digest list too short", (d) => ({ ...d, checkpointDigests: [] }), /exactly 1 checkpoint digests/],
  ["digest list too long", (d) => ({ ...d, checkpointDigests: [d.checkpointDigests[0], d.checkpointDigests[0]] }), /exactly 1 checkpoint digests/],
  ["digest not 32 bytes", (d) => ({ ...d, checkpointDigests: ["0102"] }), /checkpointDigests\[0\]/],
  ["a group from the future at Harvested", (d) => ({ ...d, processing: processed().processing }), /processing must be empty at Harvested/],
];
const NEGATIVES_PROCESSED: Mut[] = [
  ["processing missing at Processed", (d) => ({ ...d, processing: null }), /processing is required at Processed/],
  ["made tea above accepted leaf", withProc(() => ({ rejectedLeafWeightG: 100_000n, madeTeaWeightG: 400_001n, dispatchNetWeightG: 400_001n })), /exceeds the accepted green leaf/],
  ["dispatch differs from made tea", withProc(() => ({ dispatchNetWeightG: 109_999n })), /dispatchNetWeightG must equal/],
  ["manufacture before receipt", withProc((p) => ({ manufacturingDay: p.leafReceivedDay - 1n })), /manufacturingDay is before/],
  ["no packages", withProc(() => ({ packageCount: 0n })), /packageCount must be between 1/],
  ["no made tea", withProc(() => ({ madeTeaWeightG: 0n, dispatchNetWeightG: 0n })), /madeTeaWeightG must be between 1/],
  ["negative rejected leaf", withProc(() => ({ rejectedLeafWeightG: -1n })), /rejectedLeafWeightG must be between 0/],
  ["empty grade", withProc(() => ({ teaGrade: "" })), /teaGrade must not be empty/],
];
const NEGATIVES_BROKERED: Mut[] = [
  ["sample takes everything", withBro(() => ({ sampleWeightG: 110_000n, auctionQuantityG: 0n })), /sampleWeightG must be below/],
  ["auction quantity ignores the sample", withBro(() => ({ sampleWeightG: 1_000n })), /auctionQuantityG must equal/],
  ["auction scheduled before receipt", withBro((b) => ({ scheduledAuctionDay: b.receivedDay - 1n })), /scheduledAuctionDay is before/],
  ["empty lot number", withBro(() => ({ auctionLotNo: "" })), /auctionLotNo must not be empty/],
];
const NEGATIVES_SOLD: Mut[] = [
  ["zero price", withSale(() => ({ winningPriceMinorPerKg: 0n, totalSaleMinor: 0n })), /winningPriceMinorPerKg must be between 1/],
  ["wrong total", withSale(() => ({ totalSaleMinor: 13_750_001n })), /totalSaleMinor must equal/],
  ["demo-manual with a Midnight id", withSale(() => ({ midnightAuctionId: "MN-1" })), /demo-manual sale must not carry Midnight/],
  ["Midnight without references", withSale(() => ({ source: "midnight" })), /needs both midnightAuctionId and midnightResultRef/],
  ["Midnight with one reference", withSale(() => ({ source: "midnight", midnightAuctionId: "MN-1" })), /needs both/],
  ["unknown source", withSale(() => ({ source: "other" as unknown as "midnight" })), /sale.source must be one of/],
  ["no finalisation time", withSale(() => ({ finalizedAtMs: 0n })), /finalizedAtMs must be between 1/],
  ["sale missing at Sold", (d) => ({ ...d, sale: null }), /sale is required at Sold/],
];
const NEGATIVES_EXPORTED: Mut[] = [
  ["lowercase country", withExp(() => ({ destinationCountry: "de" })), /ISO 3166-1 alpha-2/],
  ["three-letter country", withExp(() => ({ destinationCountry: "DEU" })), /ISO 3166-1 alpha-2/],
  ["short commitment", withExp(() => ({ shipmentCommitment: "c3c3" })), /shipmentCommitment must be a 64-hex/],
  ["empty commitment", withExp(() => ({ cusdecCommitment: "" })), /cusdecCommitment/],
  ["exported differs from received", withExp(() => ({ exportedWeightG: 109_999n })), /exportedWeightG must equal/],
  ["shipment before receipt", withExp((e) => ({ shipmentDay: e.receivedDay - 1n })), /shipmentDay is before/],
  ["unknown packaging", withExp(() => ({ packagingType: "Pallet" as unknown as "Bulk" })), /packagingType must be one of/],
];

const runNegs = (label: string, base: () => LotDatumV2, muts: Mut[]) => {
  test(`well-formedness (${label}): every mutation is reported, the unmodified datum is clean`, () => {
    assert.deepEqual(datumV2Problems(base()), [], "control");
    for (const [what, mut, re] of muts) {
      const problems = datumV2Problems(mut(base()));
      assert.ok(problems.some((p) => re.test(p)), `${what}: expected ${re}, got ${JSON.stringify(problems)}`);
    }
  });
};
runNegs("Harvested", harvested, NEGATIVES);
runNegs("Processed", processed, NEGATIVES_PROCESSED);
runNegs("Brokered", brokered, NEGATIVES_BROKERED);
runNegs("Sold", sold, NEGATIVES_SOLD);
runNegs("Exported", exported, NEGATIVES_EXPORTED);

test("encoding refuses a malformed datum with every problem listed, unless told otherwise", () => {
  const bad = { ...processed(), processing: { ...processed().processing!, teaGrade: "", packageCount: 0n } };
  assert.throws(() => lotDatumV2Cbor(bad), (e: unknown) => e instanceof DatumV2Error && e.problems.length === 2 && /teaGrade/.test(e.message) && /packageCount/.test(e.message));
  assert.throws(() => assertDatumV2(bad), DatumV2Error);
  // negative tests may encode anything encodable
  assert.doesNotThrow(() => lotDatumV2Cbor(bad, { unchecked: true }));
  // ...but not something that cannot be encoded at all
  assert.throws(() => lotDatumV2Cbor({ ...harvested(), stage: "Done" as unknown as "Harvested" }, { unchecked: true }), /unknown stage/);
  assert.throws(() => lotDatumV2Cbor(withSale(() => ({ source: "other" as unknown as "midnight" }))(sold()), { unchecked: true }), /unknown sale source/);
});

test("the stage-by-stage datum grows by exactly one group and one digest per checkpoint", () => {
  const stages = [harvested(), processed(), brokered(), sold(), exported()];
  stages.forEach((d, i) => {
    assert.equal(d.checkpointDigests.length, i + 1);
    assert.deepEqual([d.processing, d.brokerage, d.sale, d.export].map((g) => g !== null), [i >= 1, i >= 2, i >= 3, i >= 4]);
  });
  // origin and earlier groups are carried unchanged
  assert.deepEqual(processed().origin, harvested().origin);
  assert.deepEqual(exported().processing, sold().processing);
  assert.deepEqual(bulkExported().export!.packagingType, "Bulk");
  assert.equal(midnightSold().sale!.source, "midnight");
});

test("redeemer helpers are shared with v1 (the actions did not change)", () => {
  // CreateLot { seed } and Advance keep their v1 shapes; the v2 contract takes the same redeemers
  assert.equal(dataToCbor({ constructor: 0, fields: [] }), "d87980");
});
