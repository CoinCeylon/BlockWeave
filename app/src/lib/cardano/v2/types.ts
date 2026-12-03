// Schema v2 datum types (branch a/schema-v2). Mirrors contracts/cardano/lib/teatrail/types.ak, which is the
// source of truth: field ORDER and constructor indexes are part of the on-chain encoding.
//
// Units (TeaTrail-Full-Schema.md section 4): weights are whole GRAMS, dates are UTC DAY NUMBERS (days since
// 1970-01-01), timestamps are epoch MILLISECONDS, money is LKR minor units (CENTS) per kg. Every integer is a
// bigint here: a sale total can exceed 2^53. Hashes and key hashes are lowercase hex; text is UTF-8.
//
// v2 is a different script from v1. Nothing here reads or writes v1 datums.
import type { Stage } from "../../types";
import type { SaleSource } from "../saleHandoff";

export type { SaleSource };
export type PackagingType = "RetailPackets" | "Bulk";

export type OriginV2 = {
  estateId: string;
  estateName: string;
  teaLandRegistrationNo: string;
  teaRegion: string;
  harvestBatchNo: string;
  harvestDay: bigint;
  greenLeafWeightG: bigint;
  intendedFactoryId: string;
};

export type ProcessingV2 = {
  factoryId: string;
  factoryRegistrationNo: string;
  leafReceivedDay: bigint;
  receivedGreenLeafWeightG: bigint;
  rejectedLeafWeightG: bigint;
  manufacturingBatchNo: string;
  manufacturingDay: bigint;
  teaType: string;
  manufacturingMethod: string;
  teaGrade: string;
  madeTeaWeightG: bigint;
  factoryInvoiceNo: string;
  sellingMark: string;
  packageCount: bigint;
  dispatchNetWeightG: bigint;
};

export type BrokerageV2 = {
  brokerId: string;
  brokerRegistrationNo: string;
  brokerCode: string;
  receivedDay: bigint;
  receivedWeightG: bigint;
  receivedPackageCount: bigint;
  sampleWeightG: bigint;
  auctionSaleNo: string;
  auctionLotNo: string;
  auctionQuantityG: bigint;
  scheduledAuctionDay: bigint;
};

export type SaleV2 = {
  auctioneerId: string;
  saleAttemptId: string;
  source: SaleSource;
  midnightAuctionId: string | null;
  midnightResultRef: string | null;
  winnerId: string;
  winningPriceMinorPerKg: bigint;
  soldQuantityG: bigint;
  totalSaleMinor: bigint;
  finalizedAtMs: bigint;
  saleConfirmationNo: string;
};

export type ExportV2 = {
  exporterId: string;
  exporterRegistrationNo: string;
  receivedDay: bigint;
  receivedWeightG: bigint;
  finalProductBatchNo: string;
  packagingType: PackagingType;
  destinationCountry: string;
  exportedWeightG: bigint;
  shipmentDay: bigint;
  shipmentCommitment: string;
  authorizationCommitment: string;
  cusdecCommitment: string;
};

/** Decoded LotDatum v2. Groups after `origin` are null until their stage. */
export type LotDatumV2 = {
  schemaVersion: 2;
  /** 64-hex NFT asset name */
  lotName: string;
  lotId: string;
  /** 56-hex payment key hash */
  estate: string;
  stage: Stage;
  /** 56-hex payment key hash of the latest checkpoint's signer */
  holder: string;
  origin: OriginV2;
  processing: ProcessingV2 | null;
  brokerage: BrokerageV2 | null;
  sale: SaleV2 | null;
  export: ExportV2 | null;
  /** one 64-hex SHA-256 per confirmed stage, in order */
  checkpointDigests: string[];
};
