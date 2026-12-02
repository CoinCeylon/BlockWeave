// Orchestration for `npm run cardano:advance`, side effects injected so every path (including the
// failure paths) runs against a fake chain in tests. Same safety model as the mint runner:
//  * The signed transaction is written to the journal BEFORE it is submitted. Re-submitting the
//    identical bytes is idempotent on Cardano, so the journal is always enough to finish a checkpoint.
//  * Every transaction has a TTL. Once the chain tip passes it, the transaction can never be
//    included, so "expired" is a proof of failure, not a guess.
//  * A new checkpoint for a lot is REFUSED while an earlier one for that lot is neither confirmed
//    nor expired (it would be built from a lot UTxO that is about to be spent).
//  * Nothing is ever auto-resubmitted; `--resubmit` is explicit. Secrets are never logged.
// Exit codes: 0 done and fully verified; 1 nothing new was submitted (error, declined, blocked);
// 2 a transaction was submitted but is not confirmed/verified yet (use --recover).
import type { UTxO } from "@meshsdk/core";
import { fmtAda } from "../../src/lib/cardano/funding";
import { nextStageOf, roleForStage, CHECKPOINT_ROLES, type AdvanceInput, type BuiltAdvance, type CheckpointRole } from "../../src/lib/cardano/advanceTx";
import type { LotDatumFields } from "../../src/lib/cardano/codecs";
import { isPureAda, lovelaceOf } from "../../src/lib/cardano/mintTx";
import { assessPrep, CHECKPOINT_PREP } from "../../src/lib/cardano/utxoPrep";
import type { Stage } from "../../src/lib/types";
import type { AdvanceReport } from "./advanceVerify";
import type { LotState } from "./lotState";
import { classify, type JournalStatus, type Resolution } from "./mintRunner";

export type AdvanceEntry = {
  txHash: string;
  status: JournalStatus;
  createdAt: string;
  updatedAt: string;
  lotName: string;
  assetUnit: string;
  role: CheckpointRole;
  fromStage: Stage;
  toStage: Stage;
  lotInput: { txHash: string; outputIndex: number };
  collateral: { txHash: string; outputIndex: number };
  ttlSlot: number;
  /** signed transaction CBOR: public data, safe to store */
  signedTx: string;
  policyId: string;
  scriptAddress: string;
  oldDatum: LotDatumFields;
  datum: LotDatumFields;
  /** "demo-manual" for a Sold checkpoint until the Midnight handoff exists */
  saleSource?: "demo-manual";
  note?: string;
};
export type AdvanceJournal = { entries: AdvanceEntry[] };

export interface AdvanceDeps {
  scriptAddress: string;
  policyId: string;
  utxos(role: CheckpointRole): Promise<UTxO[]>;
  /** current chain state of the lot, read strictly from the lot name alone */
  lotState(lotName: string): Promise<LotState>;
  tip(): Promise<{ slot: number; height: number }>;
  txDetail(txHash: string): Promise<{ block: string; blockHeight: number; validContract: boolean } | null>;
  /** Builds and evaluates (real chain parameters + evaluator). Must NOT sign or submit. */
  build(a: { role: CheckpointRole; lot: UTxO; collateral: UTxO; spendable: UTxO[]; advance: AdvanceInput }): Promise<BuiltAdvance>;
  /** Signs with the role's wallet; must verify the tx id is unchanged. */
  sign(role: CheckpointRole, unsignedTx: string, expectedTxHash: string): Promise<string>;
  submit(signedTx: string): Promise<string>;
  verify(e: AdvanceEntry): Promise<AdvanceReport>;
  journal: { read(): AdvanceJournal; write(j: AdvanceJournal): void };
  confirm(prompt: string): Promise<boolean>;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
  now(): string;
}

export type AdvanceOptions = {
  /** required for a new checkpoint; with --recover it limits recovery to one lot (omit = every open entry) */
  lotName?: string;
  role?: CheckpointRole;
  advance: AdvanceInput;
  dryRun: boolean;
  recover: boolean;
  resubmit: boolean;
  timeoutMs: number;
  pollMs: number;
};

const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;
const isActive = (e: AdvanceEntry) => e.status === "prepared" || e.status === "submitted";

function update(deps: AdvanceDeps, txHash: string, patch: Partial<AdvanceEntry>) {
  const j = deps.journal.read();
  const i = j.entries.findIndex((x) => x.txHash === txHash);
  if (i < 0) throw new Error(`journal has no entry ${txHash}`);
  j.entries[i] = { ...j.entries[i], ...patch, updatedAt: deps.now() };
  deps.journal.write(j);
}

function report(deps: AdvanceDeps, r: AdvanceReport) {
  deps.log("\nON-CHAIN VERIFICATION");
  for (const c of r.checks) deps.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : ` -- ${c.detail}`}`);
  deps.log(r.ok ? "\nAll checks passed." : "\nSome checks failed; see FAIL lines above.");
}

async function finishConfirmed(deps: AdvanceDeps, e: AdvanceEntry): Promise<boolean> {
  update(deps, e.txHash, { status: "confirmed" });
  // the indexer can trail the node by a few seconds: retry verification a few times
  let r = await deps.verify(e);
  for (let i = 0; i < 5 && !r.ok; i++) {
    await deps.sleep(5000);
    r = await deps.verify(e);
  }
  report(deps, r);
  if (r.ok) deps.log(`\nCheckpoint recorded: ${e.fromStage} -> ${e.toStage} by the ${e.role}.\n  lot name  ${e.lotName}\n  tx        ${e.txHash}\n  holder    ${e.datum.holder}`);
  return r.ok;
}

/** Polls until the tx is confirmed, expires, or the timeout elapses. */
async function waitFor(deps: AdvanceDeps, e: Pick<AdvanceEntry, "txHash" | "ttlSlot">, opts: Pick<AdvanceOptions, "timeoutMs" | "pollMs">): Promise<Resolution> {
  for (let waited = 0; ; waited += opts.pollMs) {
    let r: Resolution = "pending";
    try { r = await classify(deps, e); } catch { /* transient read error: poll again */ }
    if (r !== "pending") return r;
    if (waited >= opts.timeoutMs) return "pending";
    await deps.sleep(opts.pollMs);
  }
}

/**
 * Resolves open entries (for `lotName`, or every lot when undefined). "clear": nothing open (or it
 * all expired), the way is free. "done": an earlier checkpoint was just confirmed and verified; stop
 * there. Otherwise the exit code to stop with.
 */
async function settleOpenEntries(deps: AdvanceDeps, opts: AdvanceOptions, wait: boolean): Promise<"clear" | "done" | 1 | 2> {
  const open = deps.journal.read().entries.filter((e) => isActive(e) && (!opts.lotName || e.lotName === opts.lotName));
  let code: "clear" | "done" | 1 | 2 = "clear";
  for (const e of open) {
    deps.log(`\nEarlier checkpoint ${e.txHash} (${e.fromStage} -> ${e.toStage}, lot ${e.lotName.slice(0, 12)}…) is ${e.status}.`);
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
      deps.log("  Its TTL has passed and it never confirmed, so it can never be included. Marked abandoned; the lot is free again.");
    } else {
      deps.log("  It is still pending: neither confirmed nor past its TTL. It may yet confirm, so a new checkpoint for this lot is NOT started.");
      deps.log("  Run `npm run cardano:advance -- --recover` (add --resubmit to send the stored transaction again).");
      code = 2;
    }
  }
  return code;
}

export async function runAdvance(deps: AdvanceDeps, opts: AdvanceOptions): Promise<0 | 1 | 2> {
  const { log } = deps;

  // 0. earlier attempts first (only this lot's, so other lots are never blocked)
  const settled = await settleOpenEntries(deps, opts, opts.recover);
  if (opts.recover) {
    if (settled === "clear") log("\nNothing left to recover.");
    return settled === "clear" || settled === "done" ? 0 : settled;
  }
  if (settled === "done") { log("\nThe earlier checkpoint is finished. Run the command again to record the next one."); return 0; }
  if (settled !== "clear") return 1; // pending/unverified earlier checkpoint: no new submission

  // 1. arguments
  if (!opts.lotName) { log("\nPass --lot <64-hex lot name>."); return 1; }
  if (!opts.role) { log(`\nPass --role <${CHECKPOINT_ROLES.join("|")}>.`); return 1; }
  if (!(CHECKPOINT_ROLES as readonly string[]).includes(opts.role)) { log(`\n--role must be one of ${CHECKPOINT_ROLES.join(", ")} (the estate only mints).`); return 1; }
  const role = opts.role;

  // 2. the lot's current state, straight from the chain
  let lot: LotState;
  try {
    lot = await deps.lotState(opts.lotName);
  } catch (e) {
    log(`\nCould not read the lot from the chain: ${(e as Error).message}`);
    return 1;
  }
  const from = lot.datum.stage;
  const to = nextStageOf(from);
  if (!to) { log(`\nThis lot is already ${from}. That is the final stage; nothing can follow it.`); return 1; }
  if (roleForStage(to) !== role) {
    log(`\nThis lot is at ${from}. The next step is ${to}, which only the ${roleForStage(to)} can sign (you passed --role ${role}).`);
    return 1;
  }

  // 3. wallet shape
  const utxos = await deps.utxos(role);
  const prep = assessPrep(utxos, CHECKPOINT_PREP);
  if (prep.status !== "ready") {
    log(`\nThe ${role} wallet is not ready for a script transaction: ${prep.status === "blocked" ? prep.reason : "it has no separate collateral UTxO"}.`);
    if (prep.status === "split") log(`Run \`npm run cardano:prepare -- --role ${role}\` first (it carves a 5 tADA collateral UTxO out of the big one).`);
    return 1;
  }
  const spendable = utxos.filter((u) => isPureAda(u) && ref(u) !== ref(prep.collateral));

  // 4. build + evaluate against the real chain parameters
  let built: BuiltAdvance;
  try {
    built = await deps.build({ role, lot: lot.utxo, collateral: prep.collateral, spendable, advance: opts.advance });
  } catch (e) {
    log(`\nCould not build the checkpoint: ${(e as Error).message}`);
    return 1;
  }
  const d = built.datum;
  log(`\nCHECKPOINT PLAN (Cardano Preprod): ${built.fromStage} -> ${built.toStage}`);
  log(`  lot name   ${built.lotName}`);
  log(`  signer     the ${role} wallet (key ${d.holder})`);
  log(`  spends     ${ref(lot.utxo)} (the lot's script UTxO, redeemer Advance)`);
  log(`  continues  ${deps.scriptAddress}  (same NFT + ${fmtAda(built.lockedLovelace)} tADA, inline datum)`);
  log(`  datum      stage ${d.stage} / holder ${role}${d.note ? ` / note "${d.note}"` : ""}${d.sale ? ` / sale ${d.sale.priceLkr} LKR to ${d.sale.winner} (auction ${d.sale.auctionId}; source demo-manual)` : ""}`);
  log(`  origin     ${d.region} / ${d.grade} / ${d.weightKg} kg / harvested ${new Date(d.harvestDate).toISOString().slice(0, 10)} (unchanged)`);
  log(`  collateral ${ref(prep.collateral)} (${fmtAda(lovelaceOf(prep.collateral))} tADA, the ${role}'s own, not spent unless the script fails)`);
  log(`  fee        ${fmtAda(built.fee)} tADA   TTL slot ${built.ttlSlot}   tx ${built.txHash}`);
  log("  The real validator accepted this transaction during evaluation.");
  if (opts.dryRun) { log("\nDry run: nothing was signed or submitted."); return 0; }

  // 5. confirmation
  if (!(await deps.confirm('\nType "advance" to sign and submit this transaction on Preprod (anything else cancels): '))) {
    log("Cancelled. Nothing was submitted.");
    return 1;
  }

  // 6. sign, then journal BEFORE submitting
  let signedTx: string;
  try {
    signedTx = await deps.sign(role, built.unsignedTx, built.txHash);
  } catch (e) {
    log(`\nSigning failed: ${(e as Error).message}`);
    return 1;
  }
  const now = deps.now();
  const entry: AdvanceEntry = {
    txHash: built.txHash, status: "prepared", createdAt: now, updatedAt: now, lotName: built.lotName, assetUnit: built.assetUnit,
    role, fromStage: built.fromStage, toStage: built.toStage, lotInput: built.lotInput, collateral: built.collateral,
    ttlSlot: built.ttlSlot, signedTx, policyId: deps.policyId, scriptAddress: deps.scriptAddress,
    oldDatum: built.oldDatum, datum: built.datum, ...(built.toStage === "Sold" ? { saleSource: "demo-manual" as const } : {}),
  };
  const j = deps.journal.read();
  j.entries.push(entry);
  deps.journal.write(j);

  // 7. submit
  try {
    const h = await deps.submit(signedTx);
    if (h !== built.txHash) log(`Note: provider returned ${h}, expected ${built.txHash}`);
    update(deps, built.txHash, { status: "submitted" });
    log(`\nSubmitted: ${built.txHash}`);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
      update(deps, built.txHash, { status: "abandoned", note: `rejected by the node: ${(e as Error).message.slice(0, 500)}` });
      log(`\nThe node rejected the transaction, so nothing changed on chain: ${(e as Error).message}`);
      return 1;
    }
    log(`\nSubmission result unknown: ${(e as Error).message}\nThe signed transaction is saved. Run \`npm run cardano:advance -- --recover\` to find out what happened; do not advance this lot again first.`);
    return 2;
  }

  // 8. confirm + verify
  log(`Waiting for confirmation (up to ${Math.round(opts.timeoutMs / 1000)}s)…`);
  const res = await waitFor(deps, entry, opts);
  if (res === "confirmed") return (await finishConfirmed(deps, entry)) ? 0 : 2;
  if (res === "expired") {
    update(deps, built.txHash, { status: "abandoned", note: "TTL passed without inclusion" });
    log("\nThe transaction expired without being included (the lot is unchanged). It is safe to run the checkpoint again.");
    return 1;
  }
  log(`\nNot confirmed yet. Do NOT advance this lot again. Run \`npm run cardano:advance -- --recover\` in a few minutes (tx ${built.txHash}).`);
  return 2;
}
