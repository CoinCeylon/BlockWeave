// TypeScript twins of contracts/cardano/lib/teatrail/fixtures.ak (schema v2). The VALUES must match the Aiken
// file field for field: codecsV2.test.ts decodes Aiken's own CBOR of those fixtures and compares it to these.
import type { LotDatumV2, SaleV2 } from "../../src/lib/cardano/v2/types";

const rep = (byte: string, n: number) => byte.repeat(n);

export const KEYS = {
  estate: rep("e5", 28),
  factory: rep("fa", 28),
  broker: rep("b0", 28),
  auctioneer: rep("a0", 28),
  exporter: rep("e0", 28),
  stranger: rep("99", 28),
} as const;

export const DIGEST = (n: number) => rep(`0${n}`, 32);
export const COMMITMENT = rep("c3", 32);

export const HARVEST_DAY = 20_782n;
export const FINALIZED_DAY = 20_787n;

export const harvested = (): LotDatumV2 => ({
  schemaVersion: 2,
  lotName: "2a43923f8b3f6029267ab794cbecbc510b6f862c80ce3bbb7f81085fbca0ad7f",
  lotId: "LOT-2026-0001",
  estate: KEYS.estate,
  stage: "Harvested",
  holder: KEYS.estate,
  origin: {
    estateId: "EST-DEMO-001",
    estateName: "Highland Estate (Demo)",
    teaLandRegistrationNo: "TLRS-DEMO-001",
    teaRegion: "Nuwara Eliya",
    harvestBatchNo: "HB-2026-001",
    harvestDay: HARVEST_DAY,
    greenLeafWeightG: 500_000n,
    intendedFactoryId: "FAC-DEMO-001",
  },
  processing: null,
  brokerage: null,
  sale: null,
  export: null,
  checkpointDigests: [DIGEST(1)],
});

export const processed = (): LotDatumV2 => ({
  ...harvested(),
  stage: "Processed",
  holder: KEYS.factory,
  processing: {
    factoryId: "FAC-DEMO-001",
    factoryRegistrationNo: "MF-DEMO-001",
    leafReceivedDay: HARVEST_DAY,
    receivedGreenLeafWeightG: 500_000n,
    rejectedLeafWeightG: 0n,
    manufacturingBatchNo: "MB-2026-001",
    manufacturingDay: HARVEST_DAY + 1n,
    teaType: "Black tea",
    manufacturingMethod: "Orthodox",
    teaGrade: "BOP",
    madeTeaWeightG: 110_000n,
    factoryInvoiceNo: "INV-2026-001",
    sellingMark: "HIGHLAND DEMO",
    packageCount: 10n,
    dispatchNetWeightG: 110_000n,
  },
  checkpointDigests: [DIGEST(1), DIGEST(2)],
});

export const brokered = (): LotDatumV2 => ({
  ...processed(),
  stage: "Brokered",
  holder: KEYS.broker,
  brokerage: {
    brokerId: "BRO-DEMO-001",
    brokerRegistrationNo: "BR-DEMO-001",
    brokerCode: "DTB",
    receivedDay: HARVEST_DAY + 3n,
    receivedWeightG: 110_000n,
    receivedPackageCount: 10n,
    sampleWeightG: 0n,
    auctionSaleNo: "SALE-DEMO-001",
    auctionLotNo: "LOT-0251",
    auctionQuantityG: 110_000n,
    scheduledAuctionDay: HARVEST_DAY + 5n,
  },
  checkpointDigests: [DIGEST(1), DIGEST(2), DIGEST(3)],
});

export const demoSale = (): SaleV2 => ({
  auctioneerId: "AUC-DEMO-001",
  saleAttemptId: "ATTEMPT-DEMO-001",
  source: "demo-manual",
  midnightAuctionId: null,
  midnightResultRef: null,
  winnerId: "EXP-DEMO-001",
  winningPriceMinorPerKg: 125_000n,
  soldQuantityG: 110_000n,
  totalSaleMinor: 13_750_000n,
  finalizedAtMs: FINALIZED_DAY * 86_400_000n + 36_000_000n,
  saleConfirmationNo: "SC-001",
});

export const sold = (): LotDatumV2 => ({
  ...brokered(),
  stage: "Sold",
  holder: KEYS.auctioneer,
  sale: demoSale(),
  checkpointDigests: [DIGEST(1), DIGEST(2), DIGEST(3), DIGEST(4)],
});

export const midnightSold = (): LotDatumV2 => ({
  ...sold(),
  sale: { ...demoSale(), source: "midnight", midnightAuctionId: "MN-AUCTION-1", midnightResultRef: "MN-RESULT-1" },
});

export const exported = (): LotDatumV2 => ({
  ...sold(),
  stage: "Exported",
  holder: KEYS.exporter,
  export: {
    exporterId: "EXP-DEMO-001",
    exporterRegistrationNo: "EXP-DEMO-001",
    receivedDay: FINALIZED_DAY + 2n,
    receivedWeightG: 110_000n,
    finalProductBatchNo: "FP-001",
    packagingType: "RetailPackets",
    destinationCountry: "DE",
    exportedWeightG: 110_000n,
    shipmentDay: FINALIZED_DAY + 3n,
    shipmentCommitment: COMMITMENT,
    authorizationCommitment: COMMITMENT,
    cusdecCommitment: COMMITMENT,
  },
  checkpointDigests: [DIGEST(1), DIGEST(2), DIGEST(3), DIGEST(4), DIGEST(5)],
});

export const bulkExported = (): LotDatumV2 => ({
  ...exported(),
  sale: midnightSold().sale,
  export: { ...exported().export!, packagingType: "Bulk" },
});

/** name -> fixture, in the same names as app/tests/cardano/fixtures/aiken-v2-datums.json */
export const ALL: Record<string, () => LotDatumV2> = {
  harvested, processed, brokered, sold, midnight_sold: midnightSold, exported, bulk_exported: bulkExported,
};
