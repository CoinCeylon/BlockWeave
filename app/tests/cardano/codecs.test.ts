import test from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS,
  createLotRedeemer,
  decodeLotDatum,
  lotDatumCbor,
  sameDatum,
  utf8Hex,
  validateNewLot,
  type LotDatumFields,
} from "../../src/lib/cardano/codecs";
import { fromBuilderToPlutusData } from "@meshsdk/core-cst";
import { byteString, conStr0, integer } from "@meshsdk/core";

const ESTATE = "4021d3c8891f2746df715f8aa712a170b9d9794cdec955ef42f7e337";
const FACTORY = "7b66d3687cee7614da46b43a4ca70e918b2805a46b5f3141eafaaef6";
const NAME = "2a43923f8b3f6029267ab794cbecbc510b6f862c80ce3bbb7f81085fbca0ad7f";

const lot = (over: Partial<LotDatumFields> = {}): LotDatumFields => ({
  lotName: NAME,
  estate: ESTATE,
  region: "Nuwara Eliya",
  grade: "BOPF",
  weightKg: 1200,
  harvestDate: Date.UTC(2026, 10, 20),
  stage: "Harvested",
  holder: ESTATE,
  note: "First flush, hand plucked",
  sale: null,
  ...over,
});

test("new lot datum round-trips through CBOR", () => {
  const d = lot();
  assert.deepEqual(decodeLotDatum(lotDatumCbor(d)), d);
});

test("datum with sale and non-ASCII text round-trips", () => {
  const d = lot({
    stage: "Sold",
    holder: FACTORY,
    region: "කන්ද",
    sale: { winner: "midnight:bidder-7", priceLkr: 2450, auctionId: "auc-001" },
  });
  assert.deepEqual(decodeLotDatum(lotDatumCbor(d)), d);
});

test("every stage maps to its constructor index", () => {
  const order = ["Harvested", "Processed", "Brokered", "Sold", "Exported"] as const;
  order.forEach((stage, i) => {
    const decoded = decodeLotDatum(lotDatumCbor(lot({ stage, sale: stage === "Sold" ? { winner: "w", priceLkr: 1, auctionId: "a" } : null })));
    assert.equal(decoded.stage, stage);
    assert.equal(order.indexOf(decoded.stage), i);
  });
});

test("datum layout: Constr 0, 10 fields, None is Constr 1 [], Harvested is Constr 0 []", () => {
  const cbor = lotDatumCbor(lot());
  assert.ok(cbor.startsWith("d8799f"), "indefinite Constr 0");
  assert.ok(cbor.endsWith("d87a80ff"), "sale = None (Constr 1 []) closes the datum");
  assert.ok(cbor.includes(`5820${NAME}`), "lot_name is a 32-byte bytestring");
  assert.ok(cbor.includes("d87980"), "stage Harvested = Constr 0 []");
});

test("sale Some wraps a Sale in Constr 0", () => {
  const cbor = lotDatumCbor(lot({ stage: "Sold", holder: FACTORY, sale: { winner: "w", priceLkr: 5, auctionId: "a" } }));
  // Some(Sale{winner:"w", price:5, auction:"a"}) closes the datum: Some[ Sale[ 41'w' 05 41'a' ] ] then the datum's own break
  assert.ok(cbor.endsWith("d8799fd8799f4177054161ffffff"));
});

test("create-lot redeemer is Constr 0 [Constr 0 [txid, index]]", () => {
  const seed = { txHash: "5eed".repeat(16), outputIndex: 3 };
  const cbor = fromBuilderToPlutusData({ type: "JSON", content: createLotRedeemer(seed) as any }).toCbor();
  assert.equal(cbor, `d8799fd8799f5820${seed.txHash}03ffff`);
});

test("redeemer rejects malformed seeds", () => {
  assert.throws(() => createLotRedeemer({ txHash: "ab", outputIndex: 0 }));
  assert.throws(() => createLotRedeemer({ txHash: "5eed".repeat(16), outputIndex: -1 }));
});

test("sameDatum compares field values", () => {
  assert.ok(sameDatum(lot(), lot()));
  assert.ok(!sameDatum(lot(), lot({ weightKg: 1201 })));
});

// ---- validation (negative) -------------------------------------------------------------

test("validateNewLot accepts a good lot", () => {
  assert.doesNotThrow(() => validateNewLot(lot()));
  assert.doesNotThrow(() => validateNewLot(lot({ note: "" })));
});

test("validateNewLot rejects bad lots", () => {
  const bad: Array<[string, Partial<LotDatumFields>]> = [
    ["not Harvested", { stage: "Processed" }],
    ["holder not estate", { holder: FACTORY }],
    ["has a sale", { sale: { winner: "w", priceLkr: 1, auctionId: "a" } }],
    ["zero weight", { weightKg: 0 }],
    ["negative weight", { weightKg: -5 }],
    ["fractional weight", { weightKg: 10.5 }],
    ["huge weight", { weightKg: LIMITS.maxWeightKg + 1 }],
    ["NaN weight", { weightKg: Number.NaN }],
    ["empty region", { region: "  " }],
    ["empty grade", { grade: "" }],
    ["long region", { region: "x".repeat(LIMITS.maxRegionBytes + 1) }],
    ["long note", { note: "x".repeat(LIMITS.maxNoteBytes + 1) }],
    ["control chars", { note: "bad\u0000note" }],
    ["short lot name", { lotName: "abcd" }],
    ["uppercase lot name", { lotName: NAME.toUpperCase() }],
    ["bad estate", { estate: "zz" }],
    ["harvest before 2000", { harvestDate: 0 }],
    ["harvest in seconds not ms", { harvestDate: 1_700_000_000 }],
    ["harvest after 2100", { harvestDate: Date.UTC(2200, 0, 1) }],
  ];
  for (const [label, over] of bad) assert.throws(() => validateNewLot(lot(over)), () => true, label);
});

test("byte limits count UTF-8 bytes, not characters", () => {
  const region = "ක".repeat(30); // 90 bytes
  assert.throws(() => validateNewLot(lot({ region })));
});

// ---- decoding foreign data (negative) --------------------------------------------------

function cborOf(content: unknown) {
  return fromBuilderToPlutusData({ type: "JSON", content: content as any }).toCbor();
}

test("decode rejects data that is not a LotDatum", () => {
  assert.throws(() => decodeLotDatum(cborOf(conStr0([]))));
  assert.throws(() => decodeLotDatum(cborOf(conStr0([byteString("aa"), integer(1)]))));
  assert.throws(() => decodeLotDatum(cborOf(integer(7))));
});

test("decode rejects wrong field types and unknown stage", () => {
  const good = lotDatumCbor(lot());
  // flip the Harvested constructor (d87980) to constructor 9 (tag 1280+... use d9 0505 form) -> unknown stage
  const badStage = good.replace("d87980", "d9050580");
  assert.throws(() => decodeLotDatum(badStage));
  assert.throws(() => decodeLotDatum("zz"));
});

test("utf8Hex is plain UTF-8", () => {
  assert.equal(utf8Hex("Tea"), "546561");
});
