// Demo data for the v2 proof CLIs: a consistent origin, and for each later stage a group derived from the lot's
// PREVIOUS groups, so it satisfies every cross-group contract rule by construction (received equals declared,
// broker receipt equals dispatch, the whole lot sold, the half-up total, export equals sold, dates in order).
// Pure, deterministic for a given lot id and harvest day, and checked against the TypeScript rule mirror in
// tests/cardano/demoDataV2.test.ts.
//
// The Sold group is always a DEMO-MANUAL sale (no Midnight references): Midnight is not connected, and the
// explicit `source` field records that on chain. Nothing here pretends to be a real tea lot or a real auction.
import { sha256Hex, utf8Bytes } from "./canonical";
import { DAY_MS, dayNumberFromDate, dayOfMs, totalSaleMinor } from "./codecs";
import type { BrokerageV2, ExportV2, LotDatumV2, OriginV2, ProcessingV2, SaleV2 } from "./types";

const clean = (lotId: string) => lotId.replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase() || "DEMO";

/** An origin for a demo lot harvested on `harvestDate` (YYYY-MM-DD). */
export function demoOrigin(lotId: string, harvestDate: string, over: Partial<OriginV2> = {}): OriginV2 {
  return {
    estateId: "EST-DEMO-001",
    estateName: "Highland Estate (Demo)",
    teaLandRegistrationNo: "TLRS-DEMO-001",
    teaRegion: "Nuwara Eliya",
    harvestBatchNo: `HB-${clean(lotId)}`,
    harvestDay: dayNumberFromDate(harvestDate),
    greenLeafWeightG: 500_000n,
    intendedFactoryId: "FAC-DEMO-001",
    ...over,
  };
}

export function demoProcessing(lotId: string, o: OriginV2): ProcessingV2 {
  const madeTea = (o.greenLeafWeightG * 22n) / 100n; // a simple, declared yield for the demo; the contract imposes none
  const packages = madeTea >= 11_000n ? madeTea / 11_000n : 1n;
  return {
    factoryId: o.intendedFactoryId, factoryRegistrationNo: "MF-DEMO-001", leafReceivedDay: o.harvestDay,
    receivedGreenLeafWeightG: o.greenLeafWeightG, rejectedLeafWeightG: 0n,
    manufacturingBatchNo: `MB-${clean(lotId)}`, manufacturingDay: o.harvestDay + 1n,
    teaType: "Black tea", manufacturingMethod: "Orthodox", teaGrade: "BOP", madeTeaWeightG: madeTea,
    factoryInvoiceNo: `INV-${clean(lotId)}`, sellingMark: "HIGHLAND DEMO", packageCount: packages, dispatchNetWeightG: madeTea,
  };
}

export function demoBrokerage(lotId: string, p: ProcessingV2): BrokerageV2 {
  const received = p.manufacturingDay + 2n;
  return {
    brokerId: "BRO-DEMO-001", brokerRegistrationNo: "BR-DEMO-001", brokerCode: "DTB", receivedDay: received,
    receivedWeightG: p.dispatchNetWeightG, receivedPackageCount: p.packageCount, sampleWeightG: 0n,
    auctionSaleNo: "SALE-DEMO-001", auctionLotNo: `LOT-${clean(lotId)}`, auctionQuantityG: p.dispatchNetWeightG, scheduledAuctionDay: received + 2n,
  };
}

/** A demo-manual sale: price 1,250.00 LKR per kg, the whole lot, finalised at 10:00 UTC on the scheduled day. */
export function demoSale(lotId: string, b: BrokerageV2): SaleV2 {
  const price = 125_000n; // cents per kg
  return {
    auctioneerId: "AUC-DEMO-001", saleAttemptId: `ATTEMPT-${clean(lotId)}`, source: "demo-manual", midnightAuctionId: null, midnightResultRef: null,
    winnerId: "EXP-DEMO-001", winningPriceMinorPerKg: price, soldQuantityG: b.auctionQuantityG, totalSaleMinor: totalSaleMinor(price, b.auctionQuantityG),
    finalizedAtMs: b.scheduledAuctionDay * DAY_MS + 10n * 3_600_000n, saleConfirmationNo: `SC-${clean(lotId)}`,
  };
}

export async function demoExport(lotId: string, s: SaleV2): Promise<ExportV2> {
  const received = dayOfMs(s.finalizedAtMs) + 2n;
  const ref = async (label: string) => sha256Hex(utf8Bytes(`${label}-${clean(lotId)}`)); // a commitment to an approved reference, never the reference itself
  return {
    exporterId: s.winnerId, exporterRegistrationNo: "EXP-DEMO-001", receivedDay: received, receivedWeightG: s.soldQuantityG,
    finalProductBatchNo: `FP-${clean(lotId)}`, packagingType: "RetailPackets", destinationCountry: "DE", exportedWeightG: s.soldQuantityG, shipmentDay: received + 1n,
    shipmentCommitment: await ref("SHIP"), authorizationCommitment: await ref("EP"), cusdecCommitment: await ref("CUSDEC"),
  };
}

/** The group the NEXT stage needs, derived from the lot's current datum. Null when the lot is already Exported. */
export async function demoNextGroup(d: LotDatumV2): Promise<{ stage: "Processed" | "Brokered" | "Sold" | "Exported"; group: ProcessingV2 | BrokerageV2 | SaleV2 | ExportV2 } | null> {
  switch (d.stage) {
    case "Harvested": return { stage: "Processed", group: demoProcessing(d.lotId, d.origin) };
    case "Processed": return { stage: "Brokered", group: demoBrokerage(d.lotId, d.processing!) };
    case "Brokered": return { stage: "Sold", group: demoSale(d.lotId, d.brokerage!) };
    case "Sold": return { stage: "Exported", group: await demoExport(d.lotId, d.sale!) };
    case "Exported": return null;
  }
}

/** The harvest date for a demo lot: ten days before `now`, so every later demo date is on or before today. */
export const defaultHarvestDate = (now = new Date()): string => new Date(now.getTime() - 10 * 86_400_000).toISOString().slice(0, 10);
