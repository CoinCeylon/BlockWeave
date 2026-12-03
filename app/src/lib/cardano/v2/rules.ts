// TypeScript mirror of contracts/cardano/lib/teatrail/rules.ak (schema v2), rule for rule, with a readable
// message for each. The Aiken validator is the authority; this file exists so a builder can refuse a bad
// checkpoint BEFORE asking the wallet to sign, and so the UI can say why. app/tests/cardano/buildersV2.test.ts
// runs this mirror against the REAL compiled validator on dozens of datums and requires them to agree.
//
// Two levels:
//   * newLotProblems / transitionProblems  = exactly the contract's rules (nothing stricter).
//   * checkpointProblems                   = the contract's rules PLUS the spec's stricter per-datum checks
//                                            (NFC text, no control characters, ISO country code): see
//                                            datumV2Problems in codecs.ts.
import { STAGES, type Stage } from "../../types";
import { roleForStage } from "../advanceTx";
import type { Registry } from "../script";
import { DAY_MS, HASH_BYTES, MAX_QUANTITY, MAX_TEXT_BYTES, SCHEMA_VERSION, datumV2Problems, totalSaleMinor } from "./codecs";
import type { BrokerageV2, ExportV2, LotDatumV2, OriginV2, ProcessingV2, SaleV2 } from "./types";

const HEX64 = /^[0-9a-f]{64}$/;
const len = (s: string) => Buffer.byteLength(s, "utf8");
const textOk = (s: string) => len(s) > 0 && len(s) <= MAX_TEXT_BYTES;
const qtyOk = (n: bigint) => n > 0n && n <= MAX_QUANTITY;
const qty0Ok = (n: bigint) => n >= 0n && n <= MAX_QUANTITY;
const hashOk = (h: string) => HEX64.test(h) && h.length / 2 === HASH_BYTES;
const same = (a: unknown, b: unknown) => JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)) === JSON.stringify(b, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));

type Out = string[];
const need = (out: Out, ok: boolean, msg: string) => { if (!ok) out.push(msg); };
const texts = (out: Out, group: string, fields: Record<string, string>) => {
  for (const [k, v] of Object.entries(fields)) need(out, textOk(v), `${group}.${k} must be 1 to ${MAX_TEXT_BYTES} bytes`);
};

// ---- group rules (rules.ak: origin_ok, processing_ok, brokerage_ok, sale_ok, export_ok) -----------

export function originProblems(o: OriginV2): string[] {
  const out: Out = [];
  texts(out, "origin", { estateId: o.estateId, estateName: o.estateName, teaLandRegistrationNo: o.teaLandRegistrationNo, teaRegion: o.teaRegion, harvestBatchNo: o.harvestBatchNo, intendedFactoryId: o.intendedFactoryId });
  need(out, o.harvestDay > 0n, "origin.harvestDay must be positive");
  need(out, qtyOk(o.greenLeafWeightG), "origin.greenLeafWeightG must be positive and within the cap");
  return out;
}

export function processingProblems(o: OriginV2, p: ProcessingV2): string[] {
  const out: Out = [];
  texts(out, "processing", { factoryId: p.factoryId, factoryRegistrationNo: p.factoryRegistrationNo, manufacturingBatchNo: p.manufacturingBatchNo, teaType: p.teaType, manufacturingMethod: p.manufacturingMethod, teaGrade: p.teaGrade, factoryInvoiceNo: p.factoryInvoiceNo, sellingMark: p.sellingMark });
  need(out, p.leafReceivedDay >= o.harvestDay, "the leaf cannot be received before it was harvested");
  need(out, p.receivedGreenLeafWeightG === o.greenLeafWeightG, "the factory must receive exactly the weight the estate declared");
  need(out, qty0Ok(p.rejectedLeafWeightG), "rejected leaf must be zero or positive and within the cap");
  need(out, p.manufacturingDay >= p.leafReceivedDay, "manufacture cannot be before the leaf was received");
  need(out, qtyOk(p.madeTeaWeightG), "made tea must be positive and within the cap");
  need(out, p.madeTeaWeightG <= p.receivedGreenLeafWeightG - p.rejectedLeafWeightG, "made tea cannot exceed the accepted green leaf (received minus rejected)");
  need(out, qtyOk(p.packageCount), "the package count must be positive");
  need(out, p.dispatchNetWeightG === p.madeTeaWeightG, "the dispatched weight must equal the made tea");
  return out;
}

export function brokerageProblems(p: ProcessingV2, b: BrokerageV2): string[] {
  const out: Out = [];
  texts(out, "brokerage", { brokerId: b.brokerId, brokerRegistrationNo: b.brokerRegistrationNo, brokerCode: b.brokerCode, auctionSaleNo: b.auctionSaleNo, auctionLotNo: b.auctionLotNo });
  need(out, b.receivedDay >= p.manufacturingDay, "the broker cannot receive the tea before it was manufactured");
  need(out, b.receivedWeightG === p.dispatchNetWeightG, "the broker must receive exactly the weight that was dispatched");
  need(out, b.receivedPackageCount === p.packageCount, "the broker must receive the same number of packages that were dispatched");
  need(out, qty0Ok(b.sampleWeightG), "the sample weight must be zero or positive and within the cap");
  need(out, b.sampleWeightG < b.receivedWeightG, "the sample cannot take all the stock");
  need(out, b.auctionQuantityG === b.receivedWeightG - b.sampleWeightG, "the auction quantity must be the received weight minus the sample");
  need(out, b.scheduledAuctionDay >= b.receivedDay, "the auction cannot be scheduled before the tea was received");
  return out;
}

export function saleProblems(b: BrokerageV2, s: SaleV2): string[] {
  const out: Out = [];
  texts(out, "sale", { auctioneerId: s.auctioneerId, saleAttemptId: s.saleAttemptId, winnerId: s.winnerId, saleConfirmationNo: s.saleConfirmationNo });
  if (s.source === "demo-manual") need(out, s.midnightAuctionId === null && s.midnightResultRef === null, "a demo-manual sale must not carry Midnight references");
  else if (s.source === "midnight") need(out, s.midnightAuctionId !== null && s.midnightResultRef !== null && textOk(s.midnightAuctionId) && textOk(s.midnightResultRef), "a Midnight sale needs both a Midnight auction id and a result reference");
  else out.push("the sale source must be midnight or demo-manual");
  need(out, qtyOk(s.winningPriceMinorPerKg), "the winning price must be positive and within the cap");
  need(out, s.soldQuantityG === b.auctionQuantityG, "the whole listed lot must be sold");
  need(out, s.totalSaleMinor === totalSaleMinor(s.winningPriceMinorPerKg, s.soldQuantityG), "the sale total must equal (price x quantity + 500) / 1000");
  need(out, s.finalizedAtMs > 0n, "the sale needs a finalisation time");
  return out;
}

export function exportProblems(s: SaleV2, e: ExportV2): string[] {
  const out: Out = [];
  texts(out, "export", { exporterId: e.exporterId, exporterRegistrationNo: e.exporterRegistrationNo, finalProductBatchNo: e.finalProductBatchNo });
  need(out, e.receivedDay >= s.finalizedAtMs / DAY_MS, "the exporter cannot receive the tea before the auction was finalised");
  need(out, e.receivedWeightG === s.soldQuantityG, "the exporter must receive exactly what was sold");
  need(out, len(e.destinationCountry) === 2, "the destination country must be a two-letter code");
  need(out, e.exportedWeightG === e.receivedWeightG, "the exported weight must equal the received weight");
  need(out, e.shipmentDay >= e.receivedDay, "the shipment cannot be before the tea was received");
  need(out, hashOk(e.shipmentCommitment), "the shipment commitment must be a 32-byte hash");
  need(out, hashOk(e.authorizationCommitment), "the authorization commitment must be a 32-byte hash");
  need(out, hashOk(e.cusdecCommitment), "the customs-declaration commitment must be a 32-byte hash");
  return out;
}

// ---- mint ------------------------------------------------------------------------------------------

/** rules.valid_new_lot. Registry membership and the signature are separate (see mintProblems). */
export function newLotProblems(d: LotDatumV2, lotName: string): string[] {
  const out: Out = [];
  need(out, d.schemaVersion === SCHEMA_VERSION, `schemaVersion must be ${SCHEMA_VERSION}`);
  need(out, d.lotName === lotName, "the lot name must be the one derived from the seed");
  need(out, textOk(d.lotId), `lotId must be 1 to ${MAX_TEXT_BYTES} bytes`);
  need(out, d.stage === "Harvested", "a new lot must start as Harvested");
  need(out, d.holder === d.estate, "a new lot must be held by its estate");
  out.push(...originProblems(d.origin));
  need(out, d.processing === null && d.brokerage === null && d.sale === null && d.export === null, "a new lot carries only the origin group");
  need(out, d.checkpointDigests.length === 1 && d.checkpointDigests.every(hashOk), "a new lot carries exactly one 32-byte digest");
  return out;
}

/** The whole mint handler: the datum rules, the estate is registered, and the estate signs. */
export function mintProblems(registry: Registry, d: LotDatumV2, lotName: string, signatories: string[]): string[] {
  const out = newLotProblems(d, lotName);
  need(out, registry.estate.includes(d.estate), "this estate key is not in the registry");
  need(out, signatories.includes(d.estate), "the estate must sign the mint");
  return out;
}

// ---- checkpoints -------------------------------------------------------------------------------------

const nextStageOf = (s: Stage): Stage | null => { const i = STAGES.indexOf(s); return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1] : null; };

/** rules.digests_advance: the old list plus exactly one 32-byte digest at the end. */
export function digestsAdvance(old: string[], next: string[]): boolean {
  const n = old.length;
  return next.length === n + 1 && old.every((h, i) => h === next[i]) && hashOk(next[n]);
}

/** rules.valid_transition: exactly the contract's rules, each with a readable message. Empty means accepted. */
export function transitionProblems(registry: Registry, old: LotDatumV2, next: LotDatumV2, signatories: string[]): string[] {
  const expected = nextStageOf(old.stage);
  if (!expected) return [`${old.stage} is the final stage; nothing can follow it`];
  const out: Out = [];
  if (next.stage !== expected) { out.push(`the stage must move ${old.stage} -> ${expected}, not ${next.stage}`); return out; }
  need(out, next.schemaVersion === old.schemaVersion, "the schema version cannot change");
  need(out, next.lotName === old.lotName, "the lot name cannot change");
  need(out, next.lotId === old.lotId, "the lot id cannot change");
  need(out, next.estate === old.estate, "the estate cannot change");
  need(out, same(next.origin, old.origin), "the origin group cannot change");
  const role = roleForStage(expected);
  need(out, registry[role].includes(next.holder), `the holder is not a registered ${role}`);
  need(out, signatories.includes(next.holder), "the holder must sign the transaction");
  need(out, digestsAdvance(old.checkpointDigests, next.checkpointDigests), "exactly one new 32-byte digest must be appended and the earlier ones kept");

  switch (expected) {
    case "Processed":
      need(out, old.processing === null && old.brokerage === null && old.sale === null && old.export === null, "the previous state already carries a later group");
      need(out, next.brokerage === null && next.sale === null && next.export === null, "a later group is filled too early");
      if (next.processing) out.push(...processingProblems(old.origin, next.processing)); else out.push("the processing group is missing");
      break;
    case "Brokered":
      need(out, same(next.processing, old.processing), "the processing group (and the grade) cannot change");
      need(out, old.brokerage === null, "the previous state already carries a brokerage group");
      need(out, next.sale === null && next.export === null, "a later group is filled too early");
      if (old.processing && next.brokerage) out.push(...brokerageProblems(old.processing, next.brokerage)); else out.push("the processing or brokerage group is missing");
      break;
    case "Sold":
      need(out, same(next.processing, old.processing), "the processing group (and the grade) cannot change");
      need(out, same(next.brokerage, old.brokerage), "the brokerage group cannot change");
      need(out, old.sale === null, "the previous state already carries a sale");
      need(out, next.export === null, "the export group is filled too early");
      if (old.brokerage && next.sale) out.push(...saleProblems(old.brokerage, next.sale)); else out.push("the brokerage or sale group is missing");
      break;
    case "Exported":
      need(out, same(next.processing, old.processing), "the processing group (and the grade) cannot change");
      need(out, same(next.brokerage, old.brokerage), "the brokerage group cannot change");
      need(out, same(next.sale, old.sale), "the sale group cannot change");
      need(out, old.export === null, "the previous state already carries an export group");
      if (old.sale && next.export) out.push(...exportProblems(old.sale, next.export)); else out.push("the sale or export group is missing");
      break;
    default:
      out.push("a lot is never entered at Harvested by a checkpoint");
  }
  return out;
}

/** The contract's rules plus the spec's stricter per-datum checks. What a builder refuses on. */
export function checkpointProblems(registry: Registry, old: LotDatumV2, next: LotDatumV2, signatories: string[]): string[] {
  return [...transitionProblems(registry, old, next, signatories), ...datumV2Problems(next)];
}
