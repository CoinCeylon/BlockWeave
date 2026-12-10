// Tampered v2 checkpoints, generated from the datum itself: the cases the negative proofs ask the validator about.
// Used twice, on purpose: offline against the real compiled validator (tests/cardano/buildersV2.test.ts) and by
// `npm run cardano:negative-v2` against the REAL Preprod evaluator. Each case changes exactly one thing from a valid
// next datum (or one thing about who signs), so a refusal can be attributed, and the TypeScript rule mirror says in
// advance which of them the contract must accept.
//
// Evaluation only: this module builds datums, never transactions, and holds no key.
import { STAGES, type Stage } from "../../types";
import type { RoleName } from "../script";
import { lotDatumV2Cbor } from "./codecs";
import type { ExportV2, LotDatumV2 } from "./types";

export type MutationCase = {
  /** short stable id */
  id: string;
  /** the family of rule this case probes */
  group: "control" | "field" | "who-signs" | "header" | "digest" | "stage" | "group-shape" | "sale-source";
  label: string;
  next: LotDatumV2;
  /** the key hash that signs (is the required signer of) the transaction */
  signerPkh: string;
};

export type MutationInput = {
  old: LotDatumV2;
  /** the valid next datum (the control) */
  valid: LotDatumV2;
  /** the key hash of the role that SHOULD sign this step */
  signerPkh: string;
  roleKeys: Record<RoleName, string>;
  /** a key that is in no role */
  strangerPkh: string;
};

const GROUP_OF: Record<Stage, "origin" | "processing" | "brokerage" | "sale" | "export" | null> = {
  Harvested: null, Processed: "processing", Brokered: "brokerage", Sold: "sale", Exported: "export",
};
const DIGEST = (n: number) => String(n).padStart(2, "0").repeat(32);
/** a well-formed export group, to show the validator refuses it before the Exported stage */
const EARLY_EXPORT: ExportV2 = {
  exporterId: "EXP-EARLY", exporterRegistrationNo: "EXP-EARLY", receivedDay: 30_000n, receivedWeightG: 1n, finalProductBatchNo: "FP-EARLY", packagingType: "RetailPackets",
  destinationCountry: "DE", exportedWeightG: 1n, shipmentDay: 30_001n, shipmentCommitment: "c3".repeat(32), authorizationCommitment: "c3".repeat(32), cusdecCommitment: "c3".repeat(32),
};

/** Every case, control first. The group of the stage being entered must exist on `valid`. */
export function mutationsForTransition(i: MutationInput): MutationCase[] {
  const { old, valid, signerPkh } = i;
  const stage = valid.stage;
  const group = GROUP_OF[stage];
  if (!group) throw new Error("a checkpoint never enters Harvested");
  const out: MutationCase[] = [];
  let n = 0;
  // two nudges can land on the same value (1 - 1 and 0); a repeated label is the same case, so it is kept once
  const seen = new Set<string>();
  const text = (d: LotDatumV2) => JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
  const validText = text(valid);
  const add = (g: MutationCase["group"], label: string, next: LotDatumV2, signer = signerPkh) => {
    if (seen.has(label)) return;
    if (g !== "control" && signer === signerPkh && text(next) === validText) return; // a defect that changes nothing is the control again
    seen.add(label);
    out.push({ id: `${stage.toLowerCase()}-${++n}`, group: g, label, next, signerPkh: signer });
  };

  add("control", `control: the valid ${old.stage} -> ${stage} checkpoint, signed by the ${stage === "Processed" ? "factory" : stage === "Brokered" ? "broker" : stage === "Sold" ? "auctioneer" : "exporter"}`, valid);

  // 1. every field of the new group, nudged
  const g = valid[group] as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(g)) {
    if (k === "source" || k === "packagingType") continue; // enums: explicit cases below
    const variants: unknown[] = [];
    if (typeof v === "bigint") variants.push(v + 1n, v - 1n, 0n, 10n ** 16n, -v);
    else if (typeof v === "string" && k.endsWith("Commitment")) variants.push("", "c3c3", "c3".repeat(33));
    else if (typeof v === "string") variants.push("", "x".repeat(97), v + "x", v.slice(0, -1) || "y");
    for (const x of variants) if (x !== v) add("field", `${group}.${k} = ${typeof x === "bigint" ? x : JSON.stringify(String(x).slice(0, 12))}`, { ...valid, [group]: { ...g, [k]: x } } as LotDatumV2);
  }

  // 2. who signs and who is recorded as the holder
  const keys: [string, string][] = [...Object.entries(i.roleKeys), ["stranger", i.strangerPkh]];
  for (const [name, pkh] of keys) {
    if (pkh === signerPkh) continue; // the right role signing as holder IS the control
    add("who-signs", `${name} signs and is recorded as the holder`, { ...valid, holder: pkh }, pkh);
    add("who-signs", `the right role signs but the ${name} is recorded as the holder`, { ...valid, holder: pkh });
  }

  // 3. header, origin and digests
  add("header", "the lot id changes", { ...valid, lotId: "OTHER" });
  add("header", "the estate changes", { ...valid, estate: i.strangerPkh });
  add("header", "the schema version changes", { ...valid, schemaVersion: 3 as unknown as 2 });
  add("header", "the origin changes", { ...valid, origin: { ...valid.origin, teaRegion: "Fake" } });
  add("digest", "no digest is added", { ...valid, checkpointDigests: old.checkpointDigests });
  add("digest", "two digests are added", { ...valid, checkpointDigests: [...valid.checkpointDigests, DIGEST(5)] });
  add("digest", "an earlier digest is rewritten", { ...valid, checkpointDigests: [DIGEST(5), ...valid.checkpointDigests.slice(1)] });
  add("digest", "the new digest is too short", { ...valid, checkpointDigests: [...old.checkpointDigests, "0102"] });

  // 4. stage and group shape
  add("stage", "the lot goes backwards to Harvested", { ...valid, stage: "Harvested" });
  add("stage", "the lot skips ahead to Exported", { ...valid, stage: "Exported" });
  add("group-shape", `the ${group} group is missing`, { ...valid, [group]: null } as LotDatumV2);
  if (stage !== "Exported") add("group-shape", "the export group is filled too early", { ...valid, export: EARLY_EXPORT });
  for (const earlier of ["processing", "brokerage", "sale"] as const) {
    if (valid[earlier] && earlier !== group) {
      add("group-shape", `the ${earlier} group is dropped`, { ...valid, [earlier]: null } as LotDatumV2);
      const edit = earlier === "processing" ? { teaGrade: "OP" } : earlier === "brokerage" ? { brokerCode: "XYZ" } : { winnerId: "OTHER" };
      add("group-shape", `the ${earlier} group is edited (${Object.keys(edit)[0]})`, { ...valid, [earlier]: { ...valid[earlier]!, ...edit } } as LotDatumV2);
    }
  }

  // 5. the sale source rules, only where the sale is entered
  if (stage === "Sold" && valid.sale) {
    const s = valid.sale;
    add("sale-source", "a demo-manual sale carries a Midnight auction id", { ...valid, sale: { ...s, source: "demo-manual", midnightAuctionId: "MN-1" } });
    add("sale-source", "a demo-manual sale carries a Midnight result reference", { ...valid, sale: { ...s, source: "demo-manual", midnightResultRef: "R-1" } });
    add("sale-source", "a Midnight sale with both references", { ...valid, sale: { ...s, source: "midnight", midnightAuctionId: "MN-1", midnightResultRef: "R-1" } });
    add("sale-source", "a Midnight sale with no references", { ...valid, sale: { ...s, source: "midnight", midnightAuctionId: null, midnightResultRef: null } });
    add("sale-source", "a Midnight sale with only an auction id", { ...valid, sale: { ...s, source: "midnight", midnightAuctionId: "MN-1", midnightResultRef: null } });
    add("sale-source", "a Midnight sale with an empty result reference", { ...valid, sale: { ...s, source: "midnight", midnightAuctionId: "MN-1", midnightResultRef: "" } });
  }
  if (stage === "Exported" && valid.export) add("field", "bulk packaging", { ...valid, export: { ...valid.export, packagingType: "Bulk" } });

  return out;
}

/** Cases against a lot that is already Exported: nothing may follow the final stage. */
export function terminalMutations(d: LotDatumV2, roleKeys: Record<RoleName, string>, strangerPkh: string): MutationCase[] {
  if (d.stage !== "Exported") throw new Error("terminal cases are for an Exported lot");
  const out: MutationCase[] = [];
  const add = (label: string, next: LotDatumV2, signerPkh: string) => out.push({ id: `terminal-${out.length + 1}`, group: "stage", label, next, signerPkh });
  add("the exporter exports it again", { ...d, checkpointDigests: [...d.checkpointDigests, DIGEST(6)] }, roleKeys.exporter);
  add("the estate reopens it as Harvested", { ...d, stage: "Harvested", holder: roleKeys.estate, checkpointDigests: [...d.checkpointDigests, DIGEST(6)] }, roleKeys.estate);
  add("a stranger rewrites the export group", { ...d, holder: strangerPkh, checkpointDigests: [...d.checkpointDigests, DIGEST(6)] }, strangerPkh);
  return out;
}

/** The inline datum of a case, encoded without the builder's own guards (the validator must be the one to refuse). */
export const caseDatumCbor = (c: MutationCase): string => lotDatumV2Cbor(c.next, { unchecked: true });

export { STAGES };
