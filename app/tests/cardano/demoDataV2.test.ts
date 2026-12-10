// The demo data must satisfy the contract rules for ANY origin, because it is what the on-chain proof signs.
import test from "node:test";
import assert from "node:assert/strict";
import { STAGES } from "../../src/lib/types";
import { datumV2Problems, dateFromDayNumber, dayOfMs } from "../../src/lib/cardano/v2/codecs";
import { defaultHarvestDate, demoNextGroup, demoOrigin } from "../../src/lib/cardano/v2/demoData";
import { checkpointProblems, newLotProblems } from "../../src/lib/cardano/v2/rules";
import type { LotDatumV2 } from "../../src/lib/cardano/v2/types";
import { DIGEST, KEYS } from "./v2Fixtures";

const registry = { estate: [KEYS.estate], factory: [KEYS.factory], broker: [KEYS.broker], auctioneer: [KEYS.auctioneer], exporter: [KEYS.exporter] };
const HOLDER = { Harvested: KEYS.estate, Processed: KEYS.factory, Brokered: KEYS.broker, Sold: KEYS.auctioneer, Exported: KEYS.exporter };
const LOT_NAME = "ab".repeat(32);

async function journey(lotId: string, harvestDate: string, origin = demoOrigin(lotId, harvestDate)): Promise<LotDatumV2[]> {
  let d: LotDatumV2 = {
    schemaVersion: 2, lotName: LOT_NAME, lotId, estate: KEYS.estate, stage: "Harvested", holder: KEYS.estate, origin,
    processing: null, brokerage: null, sale: null, export: null, checkpointDigests: [DIGEST(1)],
  };
  assert.deepEqual(newLotProblems(d, LOT_NAME), []);
  const out = [d];
  for (let k = 1; k < 5; k++) {
    const next = await demoNextGroup(d);
    assert.ok(next, "a group exists for every stage after the mint");
    assert.equal(next.stage, STAGES[k]);
    const key = { Processed: "processing", Brokered: "brokerage", Sold: "sale", Exported: "export" }[next.stage] as "processing";
    const nd = { ...d, stage: next.stage, holder: HOLDER[next.stage], [key]: next.group, checkpointDigests: [...d.checkpointDigests, DIGEST(k + 1)] } as LotDatumV2;
    // the contract's rules (mirror) AND the spec's stricter per-datum checks both pass
    assert.deepEqual(checkpointProblems(registry, d, nd, [nd.holder]), [], `${next.stage}`);
    assert.deepEqual(datumV2Problems(nd), []);
    out.push(nd);
    d = nd;
  }
  assert.equal(await demoNextGroup(d), null, "nothing follows Exported");
  return out;
}

test("the demo journey satisfies every contract rule, for several lot ids and harvest dates", async () => {
  for (const [lotId, date] of [["LOT-2026-0001", "2026-11-25"], ["x", "2026-12-04"], ["Lot with spaces & symbols!", "2030-02-28"], ["Z", "2024-02-29"], ["ÉÉÉ-é", "2026-01-01"]] as const)
    await journey(lotId, date);
});

test("the demo journey also works for other weights (the yield is a declared ratio, packages never zero)", async () => {
  for (const g of [1_000n, 11_000n, 50_000n, 500_000n, 123_457n, 10n ** 12n]) {
    const j = await journey("W", "2026-11-25", demoOrigin("W", "2026-11-25", { greenLeafWeightG: g }));
    assert.ok(j[1].processing!.madeTeaWeightG > 0n, `weight ${g}`);
    assert.ok(j[1].processing!.packageCount >= 1n);
  }
});

test("dates stay in order and, with the default harvest date, none is in the future", async () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const harvest = defaultHarvestDate(now);
  assert.equal(harvest, "2026-11-24");
  const j = await journey("LOT-1", harvest);
  const last = j[4];
  const today = BigInt(Math.floor(now.getTime() / 86_400_000));
  for (const day of [last.origin.harvestDay, last.processing!.manufacturingDay, last.brokerage!.receivedDay, last.brokerage!.scheduledAuctionDay, dayOfMs(last.sale!.finalizedAtMs), last.export!.receivedDay, last.export!.shipmentDay])
    assert.ok(day <= today, `${dateFromDayNumber(day)} is after today`);
  assert.ok(last.export!.shipmentDay > last.origin.harvestDay);
});

test("the sale is always a labelled demo-manual one with no Midnight references, and the total is the half-up formula", async () => {
  const j = await journey("LOT-1", "2026-11-24");
  const s = j[3].sale!;
  assert.equal(s.source, "demo-manual");
  assert.equal(s.midnightAuctionId, null);
  assert.equal(s.midnightResultRef, null);
  assert.equal(s.totalSaleMinor, (s.winningPriceMinorPerKg * s.soldQuantityG + 500n) / 1000n);
  assert.equal(s.soldQuantityG, j[2].brokerage!.auctionQuantityG);
});

test("the export commitments are SHA-256 hashes (64 hex), distinct, and differ between lots", async () => {
  const a = (await journey("LOT-A", "2026-11-24"))[4].export!;
  const b = (await journey("LOT-B", "2026-11-24"))[4].export!;
  for (const h of [a.shipmentCommitment, a.authorizationCommitment, a.cusdecCommitment]) assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(new Set([a.shipmentCommitment, a.authorizationCommitment, a.cusdecCommitment]).size, 3);
  assert.notEqual(a.shipmentCommitment, b.shipmentCommitment);
});

test("the demo is deterministic: the same lot and date always give the same groups", async () => {
  const a = await journey("LOT-1", "2026-11-24");
  const b = await journey("LOT-1", "2026-11-24");
  assert.equal(JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)), JSON.stringify(b, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)));
});
