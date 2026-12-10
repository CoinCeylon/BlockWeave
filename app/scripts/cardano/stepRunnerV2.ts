// Orchestration for the schema-v2 proof commands (mint-v2, advance-v2), side effects injected so every path,
// including the failure paths, runs against fakes in tests. Same safety model as the v1 runners:
//  * The public record is STORED before anything is signed, and the signed transaction is journaled BEFORE it is
//    submitted. Re-submitting identical bytes is idempotent on Cardano, so the journal is always enough to finish.
//  * Every transaction has a TTL. Once the chain tip passes it, the transaction can never be included, so
//    "expired" is proof of failure, not a guess.
//  * A new step is REFUSED while an earlier one is neither confirmed nor expired.
//  * Nothing is auto-resubmitted; `--resubmit` is explicit. Secrets are never logged.
// Exit codes: 0 recorded and verified; 1 nothing new was submitted (error, declined, blocked); 2 a transaction was
// submitted but is not confirmed/verified yet (use --recover; do not repeat the step).
import type { Stage } from "../../src/lib/types";
import type { CheckpointEnvelopeV2 } from "../../src/lib/cardano/v2/envelope";
import { classify, type JournalStatus, type Resolution } from "./mintRunner";

export type StepEntry = {
  txHash: string;
  status: JournalStatus;
  createdAt: string;
  updatedAt: string;
  kind: "mint" | "advance";
  lotName: string;
  stage: Stage;
  digest: string;
  ttlSlot: number;
  /** signed transaction CBOR: public data, safe to store */
  signedTx: string;
  note?: string;
};
export type StepJournal = { entries: StepEntry[] };

export type StepPlan = {
  kind: "mint" | "advance";
  txHash: string;
  unsignedTx: string;
  lotName: string;
  toStage: Stage;
  ttlSlot: number;
  digest: string;
  envelope: CheckpointEnvelopeV2;
  /** the plan, in words, printed before anything is signed */
  lines: string[];
};

export interface StepDeps {
  /** Reads the chain, builds and evaluates. Must NOT store, sign or submit. */
  build(): Promise<StepPlan>;
  /** Stores the public record; returns its digest. */
  storePut(envelope: CheckpointEnvelopeV2): Promise<string>;
  /** Signs with the role's wallet; must verify the tx id is unchanged. */
  sign(unsignedTx: string, expectedTxHash: string): Promise<string>;
  submit(signedTx: string): Promise<string>;
  tip(): Promise<{ slot: number; height: number }>;
  txDetail(txHash: string): Promise<{ block: string; blockHeight: number; validContract: boolean } | null>;
  /** After confirmation: reads the lot back and verifies chain and payloads. */
  verify(entry: Pick<StepEntry, "lotName" | "stage" | "digest" | "txHash">): Promise<{ ok: boolean; lines: string[] }>;
  journal: { read(): StepJournal; write(j: StepJournal): void };
  confirm(prompt: string): Promise<boolean>;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
  now(): string;
}

export type StepOptions = { dryRun: boolean; recover: boolean; resubmit: boolean; timeoutMs: number; pollMs: number };

const isActive = (e: StepEntry) => e.status === "prepared" || e.status === "submitted";

function update(deps: StepDeps, txHash: string, patch: Partial<StepEntry>) {
  const j = deps.journal.read();
  const i = j.entries.findIndex((x) => x.txHash === txHash);
  if (i < 0) throw new Error(`journal has no entry ${txHash}`);
  j.entries[i] = { ...j.entries[i], ...patch, updatedAt: deps.now() };
  deps.journal.write(j);
}

async function finishConfirmed(deps: StepDeps, e: StepEntry): Promise<boolean> {
  update(deps, e.txHash, { status: "confirmed" });
  // the indexer can trail the node by a few seconds: retry verification a few times
  let r = await deps.verify(e);
  for (let i = 0; i < 6 && !r.ok; i++) {
    await deps.sleep(5000);
    r = await deps.verify(e);
  }
  deps.log("\nON-CHAIN VERIFICATION");
  for (const l of r.lines) deps.log(`  ${l}`);
  deps.log(r.ok ? "\nAll checks passed." : "\nSome checks failed; see FAIL lines above.");
  if (r.ok) deps.log(`\n${e.kind === "mint" ? "Lot passport minted" : `Checkpoint recorded: ${e.stage}`}.\n  lot name  ${e.lotName}\n  tx        ${e.txHash}\n  digest    ${e.digest}`);
  return r.ok;
}

async function waitFor(deps: StepDeps, e: Pick<StepEntry, "txHash" | "ttlSlot">, opts: Pick<StepOptions, "timeoutMs" | "pollMs">): Promise<Resolution> {
  for (let waited = 0; ; waited += opts.pollMs) {
    let r: Resolution = "pending";
    try { r = await classify(deps, e); } catch { /* transient read error: poll again */ }
    if (r !== "pending") return r;
    if (waited >= opts.timeoutMs) return "pending";
    await deps.sleep(opts.pollMs);
  }
}

/** Resolves journal entries that are still open. "clear": nothing was open (or it all expired). "done": an earlier step was just confirmed and verified. */
async function settleOpenEntries(deps: StepDeps, opts: StepOptions, wait: boolean): Promise<"clear" | "done" | 1 | 2> {
  const open = deps.journal.read().entries.filter(isActive);
  let code: "clear" | "done" | 1 | 2 = "clear";
  for (const e of open) {
    deps.log(`\nEarlier ${e.kind} of ${e.stage} on lot ${e.lotName.slice(0, 12)}… is ${e.status} (${e.txHash.slice(0, 12)}…).`);
    let res = await classify(deps, e);
    if (res === "pending" && opts.resubmit) {
      deps.log("  --resubmit: sending the stored signed transaction again (identical bytes, idempotent).");
      try {
        await deps.submit(e.signedTx);
        update(deps, e.txHash, { status: "submitted" });
      } catch (err) {
        deps.log(`  The node refused the resubmission: ${(err as Error).message}`);
      }
      res = await classify(deps, e);
    }
    if (res === "pending" && wait) {
      deps.log(`  Waiting up to ${Math.round(opts.timeoutMs / 1000)}s for it to confirm or expire…`);
      res = await waitFor(deps, e, opts);
    }
    if (res === "confirmed") {
      deps.log("  It is confirmed on chain.");
      if (!(await finishConfirmed(deps, e))) code = 2;
      else if (code === "clear") code = "done";
    } else if (res === "expired") {
      update(deps, e.txHash, { status: "abandoned", note: "TTL passed without the transaction being included; it can never confirm" });
      deps.log("  Its TTL has passed and it never confirmed, so it can never be included. Marked abandoned.");
    } else {
      deps.log("  It is still pending: neither confirmed nor past its TTL. It may yet confirm, so a new step is NOT started.");
      deps.log("  Run the same command with --recover (add --resubmit to send the stored transaction again).");
      code = 2;
    }
  }
  return code;
}

export async function runStep(deps: StepDeps, opts: StepOptions): Promise<0 | 1 | 2> {
  const { log } = deps;

  // 0. earlier attempts first
  const settled = await settleOpenEntries(deps, opts, opts.recover);
  if (opts.recover) {
    if (settled === "clear") log("\nNothing left to recover.");
    return settled === "clear" || settled === "done" ? 0 : settled;
  }
  if (settled === "done") { log("\nThe earlier step is finished. Run the command again for the next one."); return 0; }
  if (settled !== "clear") return 1; // pending/unverified earlier step: no new submission

  // 1. build + evaluate against the real chain parameters (no store, no signing)
  let plan: StepPlan;
  try { plan = await deps.build(); } catch (e) { log(`\nCould not build the transaction: ${(e as Error).message}`); return 1; }
  log(`\nPLAN (Cardano Preprod, schema v2): ${plan.kind === "mint" ? "mint" : `checkpoint to ${plan.toStage}`}`);
  for (const l of plan.lines) log(`  ${l}`);
  log(`  tx ${plan.txHash}   TTL slot ${plan.ttlSlot}   public record ${plan.digest}`);
  log("  The real validator accepted this transaction during evaluation.");
  if (opts.dryRun) { log("\nDry run: nothing was stored, signed or submitted."); return 0; }

  // 2. confirmation
  if (!(await deps.confirm(`\nType "go" to store the public record, sign and submit this transaction on Preprod (anything else cancels): `))) {
    log("Cancelled. Nothing was stored, signed or submitted.");
    return 1;
  }

  // 3. store the public record FIRST: a confirmed checkpoint must never point at a digest nobody can open
  try {
    const stored = await deps.storePut(plan.envelope);
    if (stored !== plan.digest) throw new Error("the store returned a different digest than the one computed");
  } catch (e) {
    log(`\nThe public record could not be stored, so nothing was signed: ${(e as Error).message}`);
    return 1;
  }

  // 4. sign, then journal BEFORE submitting
  let signedTx: string;
  try { signedTx = await deps.sign(plan.unsignedTx, plan.txHash); } catch (e) { log(`\nSigning failed: ${(e as Error).message}`); return 1; }
  const now = deps.now();
  const entry: StepEntry = { txHash: plan.txHash, status: "prepared", createdAt: now, updatedAt: now, kind: plan.kind, lotName: plan.lotName, stage: plan.toStage, digest: plan.digest, ttlSlot: plan.ttlSlot, signedTx };
  const j = deps.journal.read();
  j.entries.push(entry);
  deps.journal.write(j);

  // 5. submit
  try {
    const h = await deps.submit(signedTx);
    if (h !== plan.txHash) log(`Note: provider returned ${h}, expected ${plan.txHash}`);
    update(deps, plan.txHash, { status: "submitted" });
    log(`\nSubmitted: ${plan.txHash}`);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
      update(deps, plan.txHash, { status: "abandoned", note: `rejected by the node: ${(e as Error).message.slice(0, 500)}` });
      log(`\nThe node rejected the transaction, so nothing changed on chain: ${(e as Error).message}`);
      return 1;
    }
    log(`\nSubmission result unknown: ${(e as Error).message}\nThe signed transaction is saved. Run the same command with --recover to find out what happened; do not repeat the step first.`);
    return 2;
  }

  // 6. confirm + verify
  log(`Waiting for confirmation (up to ${Math.round(opts.timeoutMs / 1000)}s)…`);
  const res = await waitFor(deps, entry, opts);
  if (res === "confirmed") return (await finishConfirmed(deps, entry)) ? 0 : 2;
  if (res === "expired") {
    update(deps, plan.txHash, { status: "abandoned", note: "TTL passed without inclusion" });
    log("\nThe transaction expired without being included (nothing changed on chain). It is safe to run the step again.");
    return 1;
  }
  log(`\nNot confirmed yet. Do NOT repeat the step. Run it with --recover in a few minutes (tx ${plan.txHash}).`);
  return 2;
}
