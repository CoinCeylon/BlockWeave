// Orchestration for `npm run cardano:mint`, side effects injected so every path (including the
// failure paths) runs against a fake chain in tests.
//
// Safety model (why a crash or a timeout can never produce a second, unintended mint):
//  * The signed transaction is written to the journal BEFORE it is submitted. Re-submitting the
//    identical bytes is idempotent on Cardano, so the journal is always enough to finish a mint.
//  * Every transaction has a TTL. Once the chain tip passes it, the transaction can never be
//    included, so "expired" is a proof of failure, not a guess.
//  * A new mint is refused while a previous one is neither confirmed nor expired.
//  * Nothing is ever auto-resubmitted; `--resubmit` is explicit.
// Exit codes: 0 minted and fully verified; 1 nothing new was submitted (error, declined, blocked);
// 2 a transaction was submitted but is not confirmed/verified yet (use --recover).
import type { UTxO } from "@meshsdk/core";
import { fmtAda } from "../../src/lib/cardano/funding";
import type { LotDatumFields } from "../../src/lib/cardano/codecs";
import { isPureAda, lovelaceOf, type BuiltMint } from "../../src/lib/cardano/mintTx";
import { assessPrep, ESTATE_PREP } from "../../src/lib/cardano/utxoPrep";
import type { NewLotInput } from "../../src/lib/data";
import type { VerifyReport } from "./mintVerify";

export type JournalStatus = "prepared" | "submitted" | "confirmed" | "abandoned";
export type JournalEntry = {
  txHash: string;
  status: JournalStatus;
  createdAt: string;
  updatedAt: string;
  lotName: string;
  assetUnit: string;
  seed: { txHash: string; outputIndex: number };
  ttlSlot: number;
  /** signed transaction CBOR: public data, safe to store */
  signedTx: string;
  policyId: string;
  scriptAddress: string;
  datum: LotDatumFields;
  note?: string;
};
export type Journal = { entries: JournalEntry[] };

export interface MintDeps {
  estateAddress: string;
  policyId: string;
  scriptAddress: string;
  utxos(): Promise<UTxO[]>;
  tip(): Promise<{ slot: number; height: number }>;
  txDetail(txHash: string): Promise<{ block: string; blockHeight: number; validContract: boolean } | null>;
  /** Builds and evaluates (real chain parameters + evaluator). Must NOT sign or submit. */
  build(a: { seed: UTxO; collateral: UTxO; spendable: UTxO[] }): Promise<BuiltMint>;
  /** Signs with the estate wallet; must verify the tx id is unchanged. */
  sign(unsignedTx: string, expectedTxHash: string): Promise<string>;
  submit(signedTx: string): Promise<string>;
  verify(e: { lotName: string; txHash: string; datum: LotDatumFields; seed: { txHash: string; outputIndex: number } }): Promise<VerifyReport>;
  journal: { read(): Journal; write(j: Journal): void };
  confirm(prompt: string): Promise<boolean>;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
  now(): string;
}

export type MintOptions = { lot: NewLotInput; dryRun: boolean; recover: boolean; resubmit: boolean; timeoutMs: number; pollMs: number };

const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;
const isActive = (e: JournalEntry) => e.status === "prepared" || e.status === "submitted";

export type Resolution = "confirmed" | "expired" | "pending";

/** Decides what became of a journaled transaction. "expired" is only returned once the TTL has passed. */
export async function classify(deps: Pick<MintDeps, "txDetail" | "tip">, e: Pick<JournalEntry, "txHash" | "ttlSlot">): Promise<Resolution> {
  if (await deps.txDetail(e.txHash)) return "confirmed";
  const tip = await deps.tip();
  return tip.slot >= e.ttlSlot ? "expired" : "pending";
}

function update(deps: MintDeps, txHash: string, patch: Partial<JournalEntry>) {
  const j = deps.journal.read();
  const i = j.entries.findIndex((x) => x.txHash === txHash);
  if (i < 0) throw new Error(`journal has no entry ${txHash}`);
  j.entries[i] = { ...j.entries[i], ...patch, updatedAt: deps.now() };
  deps.journal.write(j);
}

function report(deps: MintDeps, r: VerifyReport) {
  deps.log("\nON-CHAIN VERIFICATION");
  for (const c of r.checks) deps.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : ` -- ${c.detail}`}`);
  deps.log(r.ok ? "\nAll checks passed." : "\nSome checks failed; see FAIL lines above.");
}

async function finishConfirmed(deps: MintDeps, e: JournalEntry): Promise<boolean> {
  update(deps, e.txHash, { status: "confirmed" });
  // the indexer can trail the node by a few seconds: retry verification a few times
  let r = await deps.verify(e);
  for (let i = 0; i < 5 && !r.ok; i++) {
    await deps.sleep(5000);
    r = await deps.verify(e);
  }
  report(deps, r);
  if (r.ok) deps.log(`\nLot passport minted.\n  lot name  ${e.lotName}\n  asset     ${e.assetUnit}\n  tx        ${e.txHash}\n  locked at ${e.scriptAddress}`);
  return r.ok;
}

/** Polls until the tx is confirmed, expires, or the timeout elapses. */
async function waitFor(deps: MintDeps, e: JournalEntry, opts: Pick<MintOptions, "timeoutMs" | "pollMs">): Promise<Resolution> {
  for (let waited = 0; ; waited += opts.pollMs) {
    let r: Resolution = "pending";
    try { r = await classify(deps, e); } catch { /* transient read error: poll again */ }
    if (r !== "pending") return r;
    if (waited >= opts.timeoutMs) return "pending";
    await deps.sleep(opts.pollMs);
  }
}

/**
 * Resolves journal entries that are still open. "clear": nothing was open (or it all expired), the
 * way is free to mint. "done": an earlier mint was just confirmed and verified; stop there.
 * Otherwise the exit code to stop with.
 */
async function settleOpenEntries(deps: MintDeps, opts: MintOptions, wait: boolean): Promise<"clear" | "done" | 1 | 2> {
  const open = deps.journal.read().entries.filter(isActive);
  let code: "clear" | "done" | 1 | 2 = "clear";
  for (const e of open) {
    deps.log(`\nEarlier mint ${e.txHash} (lot ${e.lotName.slice(0, 12)}…) is ${e.status}.`);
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
      deps.log("  Its TTL has passed and it never confirmed, so it can never be included. Marked abandoned; its seed UTxO is free again.");
    } else {
      deps.log("  It is still pending: neither confirmed nor past its TTL. It may yet confirm, so a new mint is NOT started.");
      deps.log("  Run `npm run cardano:mint -- --recover` (add --resubmit to send the stored transaction again).");
      code = 2;
    }
  }
  return code;
}

export async function runMint(deps: MintDeps, opts: MintOptions): Promise<0 | 1 | 2> {
  const { log } = deps;

  // 0. earlier attempts first
  const settled = await settleOpenEntries(deps, opts, opts.recover);
  if (opts.recover) {
    if (settled === "clear") log("\nNothing left to recover.");
    return settled === "clear" || settled === "done" ? 0 : settled;
  }
  if (settled === "done") { log("\nThe earlier mint is finished. Run the command again to mint another lot."); return 0; }
  if (settled !== "clear") return 1; // pending/unverified earlier mint: no new submission

  // 1. wallet shape
  const utxos = await deps.utxos();
  const prep = assessPrep(utxos, ESTATE_PREP);
  if (prep.status !== "ready") {
    log(`\nThe estate wallet is not ready for a script transaction: ${prep.status === "blocked" ? prep.reason : "it has no separate collateral UTxO"}.`);
    if (prep.status === "split") log("Run `npm run cardano:prepare -- --role estate` first (it carves a 5 tADA collateral UTxO out of the big one).");
    return 1;
  }
  const spendable = utxos.filter((u) => isPureAda(u) && ref(u) !== ref(prep.collateral) && ref(u) !== ref(prep.spend));

  // 2. build + evaluate against the real chain parameters
  let built: BuiltMint;
  try {
    built = await deps.build({ seed: prep.spend, collateral: prep.collateral, spendable });
  } catch (e) {
    log(`\nCould not build the mint: ${(e as Error).message}`);
    return 1;
  }
  const d = built.datum;
  log("\nMINT PLAN (Cardano Preprod)");
  log(`  lot name   ${built.lotName}   (blake2b-256 of seed ${ref(prep.spend)})`);
  log(`  asset      ${built.assetUnit}`);
  log(`  lock at    ${deps.scriptAddress}  (NFT + ${fmtAda(built.lockedLovelace)} tADA, inline datum)`);
  log(`  datum      ${d.region} / ${d.grade} / ${d.weightKg} kg / harvested ${new Date(d.harvestDate).toISOString().slice(0, 10)} / stage ${d.stage} / holder = estate${d.note ? ` / note "${d.note}"` : ""}`);
  log(`  collateral ${ref(prep.collateral)} (${fmtAda(lovelaceOf(prep.collateral))} tADA, not spent unless the script fails)`);
  log(`  fee        ${fmtAda(built.fee)} tADA   TTL slot ${built.ttlSlot}   tx ${built.txHash}`);
  log("  The real validator accepted this transaction during evaluation.");
  if (opts.dryRun) { log("\nDry run: nothing was signed or submitted."); return 0; }

  // 3. confirmation
  if (!(await deps.confirm('\nType "mint" to sign and submit this transaction on Preprod (anything else cancels): '))) {
    log("Cancelled. Nothing was submitted.");
    return 1;
  }

  // 4. sign, then journal BEFORE submitting
  let signedTx: string;
  try {
    signedTx = await deps.sign(built.unsignedTx, built.txHash);
  } catch (e) {
    log(`\nSigning failed: ${(e as Error).message}`);
    return 1;
  }
  const now = deps.now();
  const entry: JournalEntry = {
    txHash: built.txHash, status: "prepared", createdAt: now, updatedAt: now, lotName: built.lotName, assetUnit: built.assetUnit,
    seed: built.seed, ttlSlot: built.ttlSlot, signedTx, policyId: deps.policyId, scriptAddress: deps.scriptAddress, datum: built.datum,
  };
  const j = deps.journal.read();
  j.entries.push(entry);
  deps.journal.write(j);

  // 5. submit
  try {
    const h = await deps.submit(signedTx);
    if (h !== built.txHash) log(`Note: provider returned ${h}, expected ${built.txHash}`);
    update(deps, built.txHash, { status: "submitted" });
    log(`\nSubmitted: ${built.txHash}`);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
      update(deps, built.txHash, { status: "abandoned", note: `rejected by the node: ${(e as Error).message.slice(0, 500)}` });
      log(`\nThe node rejected the transaction, so nothing was minted: ${(e as Error).message}`);
      return 1;
    }
    log(`\nSubmission result unknown: ${(e as Error).message}\nThe signed transaction is saved. Run \`npm run cardano:mint -- --recover\` to find out what happened; do not mint again first.`);
    return 2;
  }

  // 6. confirm + verify
  log(`Waiting for confirmation (up to ${Math.round(opts.timeoutMs / 1000)}s)…`);
  const res = await waitFor(deps, entry, opts);
  if (res === "confirmed") return (await finishConfirmed(deps, entry)) ? 0 : 2;
  if (res === "expired") {
    update(deps, built.txHash, { status: "abandoned", note: "TTL passed without inclusion" });
    log("\nThe transaction expired without being included (nothing was minted). It is safe to run the mint again.");
    return 1;
  }
  log(`\nNot confirmed yet. Do NOT mint again. Run \`npm run cardano:mint -- --recover\` in a few minutes (tx ${built.txHash}).`);
  return 2;
}
