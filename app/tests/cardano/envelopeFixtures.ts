// A coherent five-checkpoint lot with REAL envelopes and digests, built from the v2 fixtures (fake keys). Shared by the
// digest, envelope and store tests, and written to fixtures/envelope-v2-digests.json for cross-environment parity.
import { STAGES, type Stage } from "../../src/lib/types";
import { buildEnvelope, checkpointDigest, envelopeCanonical, groupOf, type CheckpointEnvelopeV2, type OutRef } from "../../src/lib/cardano/v2/envelope";
import type { LotDatumV2 } from "../../src/lib/cardano/v2/types";
import { ALL } from "./v2Fixtures";

export const POLICY_ID = "ab".repeat(28);
export const SEED: OutRef = { txHash: "11".repeat(32), outputIndex: 0 };
/** the lot UTxO each checkpoint spends (checkpoint k spends the output created by k-1) */
export const prevRef = (k: number): OutRef => ({ txHash: String(k).repeat(64).slice(0, 64), outputIndex: 0 });
export const EVENT_AT = ["2026-11-25T08:30:00.000Z", "2026-11-26T09:00:00.000Z", "2026-11-28T10:15:00.000Z", "2026-11-30T10:00:00.000Z", "2026-12-05T06:45:00.000Z"];

export type Link = { stage: Stage; envelope: CheckpointEnvelopeV2; canonical: string; digest: string; datum: LotDatumV2 };

const BY_STAGE: Record<Stage, () => LotDatumV2> = { Harvested: ALL.harvested, Processed: ALL.processed, Brokered: ALL.brokered, Sold: ALL.sold, Exported: ALL.exported };

export async function buildChain(): Promise<Link[]> {
  const links: Link[] = [];
  const digests: string[] = [];
  for (let k = 0; k < STAGES.length; k++) {
    const stage = STAGES[k];
    const fx = BY_STAGE[stage]();
    const envelope = buildEnvelope({
      stage, assetId: POLICY_ID + fx.lotName, lotId: fx.lotId, signerKeyHash: fx.holder, eventAt: EVENT_AT[k], group: groupOf(fx, stage)!,
      ...(k === 0 ? { seedOutRef: SEED } : { previousOutRef: prevRef(k) }),
      evidenceCommitments: k === 1 ? [{ kind: "lab-report", digestAlgorithm: "SHA-256", digestHex: "a1".repeat(32), documentRef: "LAB-2026-77" }] : [],
    });
    const digest = await checkpointDigest(envelope);
    digests.push(digest);
    links.push({ stage, envelope, canonical: envelopeCanonical(envelope), digest, datum: { ...fx, checkpointDigests: [...digests] } });
  }
  return links;
}
