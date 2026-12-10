// Pure checks of a v2 lot as the read model returns it. Used by `cardano:verify-v2` and by the step runner after
// every confirmed transaction. Nothing here reads the network or holds a key.
import type { ChainLotV2 } from "../../src/lib/cardano/v2/lotView";

export type Expectation = {
  /** the stage the lot must now be in */
  stage?: string;
  /** the digest that must be the latest recorded on chain */
  digest?: string;
  /** the transaction that must have produced the latest checkpoint */
  txHash?: string;
  /** exactly this many checkpoints */
  checkpoints?: number;
};

const STAGE_COUNT: Record<string, number> = { Harvested: 1, Processed: 2, Brokered: 3, Sold: 4, Exported: 5 };

export function checkLotV2(lot: ChainLotV2 | null, want: Expectation = {}): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  let ok = true;
  const line = (pass: boolean, text: string) => { lines.push(`${pass ? "PASS" : "FAIL"}  ${text}`); if (!pass) ok = false; };

  if (!lot) { line(false, "the lot is not on this deployment"); return { ok, lines }; }
  line(true, `lot ${lot.lotId} (${lot.lotName.slice(0, 12)}…) is at stage ${lot.stage}, held by ${lot.holderName}`);
  line(lot.chain.historyOk, `chain history: every link checks out${lot.chain.historyOk ? "" : ` (${lot.chain.problems.join("; ")})`}`);
  line(lot.chain.payloadsOk, `public records: all ${lot.chain.checkpointCount} found and verified against the chain`);
  for (const [i, r] of lot.history.entries()) {
    line(r.payload.status === "verified", `checkpoint ${i + 1} ${r.stage}: digest ${r.digest.slice(0, 12)}… payload ${r.payload.status}${r.payload.problems.length ? ` (${r.payload.problems.join("; ")})` : ""}   tx ${r.txHash.slice(0, 12)}…`);
  }
  line(lot.history.length === STAGE_COUNT[lot.stage], `${lot.history.length} checkpoint(s) for stage ${lot.stage} (expected ${STAGE_COUNT[lot.stage]})`);
  if (want.stage !== undefined) line(lot.stage === want.stage, `stage is ${want.stage}`);
  if (want.checkpoints !== undefined) line(lot.history.length === want.checkpoints, `${want.checkpoints} checkpoint(s) recorded`);
  const last = lot.history[lot.history.length - 1];
  if (want.digest !== undefined) line(last?.digest === want.digest, "the latest digest on chain is the one the step computed");
  if (want.txHash !== undefined) line(last?.txHash === want.txHash, "the latest checkpoint was produced by the step's transaction");
  return { ok, lines };
}
