// Orchestration for `npm run cardano:prepare`, side effects injected so it runs against a fake
// chain in tests. Exit codes: 0 every requested wallet is ready; 1 nothing was submitted for the
// remaining problem (blocked, declined, error); 2 something was submitted but is not verified yet.
import type { UTxO } from "@meshsdk/core";
import { fmtAda } from "../../src/lib/cardano/funding";
import { assessPrep, type PrepAssessment, type PrepPolicy } from "../../src/lib/cardano/utxoPrep";
import type { RoleName } from "../../src/lib/cardano/script";

export type Prepared = { signedTx: string; txHash: string; fee: bigint };

export interface PrepareDeps {
  utxos(role: RoleName): Promise<UTxO[]>;
  txStatus(txHash: string): Promise<{ confirmed: boolean }>;
  /** Loads the role's wallet, checks its address, builds and signs the split. Must NOT submit. */
  prepareSplit(role: RoleName, source: UTxO, collateralLovelace: bigint): Promise<Prepared>;
  submit(signedTx: string): Promise<string>;
  confirm(prompt: string): Promise<boolean>;
  pending: { read(): Partial<Record<RoleName, string>>; write(m: Partial<Record<RoleName, string>>): void };
  log(line: string): void;
  sleep(ms: number): Promise<void>;
}

export type PrepareOptions = { roles: RoleName[]; policyFor(role: RoleName): PrepPolicy; dryRun: boolean; timeoutMs: number; pollMs: number };

const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;

export async function runPrepare(deps: PrepareDeps, opts: PrepareOptions): Promise<0 | 1 | 2> {
  const { log } = deps;
  let pending = deps.pending.read();

  // 0. never plan on top of an unconfirmed earlier split
  for (const role of opts.roles) {
    const h = pending[role];
    if (!h) continue;
    const s = await deps.txStatus(h);
    if (!s.confirmed) {
      log(`An earlier prepare transaction for ${role} is not confirmed yet: ${h}\nWait for it (Preprod explorer), then re-run. Do not resend it.`);
      return 1;
    }
    delete pending[role];
    deps.pending.write(pending);
  }

  // 1. assess
  const assessed: { role: RoleName; a: PrepAssessment }[] = [];
  for (const role of opts.roles) assessed.push({ role, a: assessPrep(await deps.utxos(role), opts.policyFor(role)) });
  log("\nUTXO READINESS");
  let blocked = false;
  for (const { role, a } of assessed) {
    if (a.status === "ready") log(`  ${role.padEnd(11)} ready   collateral ${ref(a.collateral)} (${fmtAda(BigInt(a.collateral.output.amount[0].quantity))} tADA), spend ${ref(a.spend)} (${fmtAda(BigInt(a.spend.output.amount[0].quantity))} tADA)`);
    else if (a.status === "split") log(`  ${role.padEnd(11)} SPLIT   carve ${fmtAda(a.collateralLovelace)} tADA collateral out of ${ref(a.source)} (${fmtAda(BigInt(a.source.output.amount[0].quantity))} tADA); the remainder stays as the spend UTxO`);
    else { blocked = true; log(`  ${role.padEnd(11)} BLOCKED ${a.reason}`); }
  }
  const splits = assessed.filter((x): x is { role: RoleName; a: Extract<PrepAssessment, { status: "split" }> } => x.a.status === "split");
  if (opts.dryRun) { log("\nDry run: nothing was signed or submitted."); return blocked ? 1 : 0; }
  if (splits.length === 0) { log(blocked ? "\nNothing can be prepared." : "\nAll requested wallets are ready."); return blocked ? 1 : 0; }

  // 2. confirmation
  if (!(await deps.confirm(`\nType "prepare" to sign and submit ${splits.length} self-transfer${splits.length > 1 ? "s" : ""} on Preprod (anything else cancels): `))) {
    log("Cancelled. Nothing was submitted.");
    return 1;
  }

  // 3. build and sign everything before submitting anything
  const prepared: { role: RoleName; p: Prepared }[] = [];
  try {
    for (const { role, a } of splits) {
      const p = await deps.prepareSplit(role, a.source, a.collateralLovelace);
      const cap = opts.policyFor(role).feeBufferLovelace;
      if (p.fee > cap) throw new Error(`fee ${fmtAda(p.fee)} tADA for ${role} exceeds the ${fmtAda(cap)} tADA safety buffer`);
      prepared.push({ role, p });
    }
  } catch (e) {
    log(`\nAborted before submitting anything: ${(e as Error).message}`);
    return 1;
  }

  // 4. submit, journaling each hash immediately
  const submitted: { role: RoleName; hash: string }[] = [];
  try {
    for (const { role, p } of prepared) {
      const h = await deps.submit(p.signedTx);
      if (h !== p.txHash) log(`Note: provider returned ${h}, expected ${p.txHash}`);
      submitted.push({ role, hash: h });
      pending = { ...pending, [role]: h };
      deps.pending.write(pending);
      log(`Submitted ${role}: ${h}`);
    }
  } catch (e) {
    log(`\nSubmission failed after ${submitted.length}/${prepared.length}: ${(e as Error).message}`);
    if (submitted.length) log("Submitted hashes are saved; re-running waits for them first.");
    return submitted.length ? 2 : 1;
  }

  // 5. wait
  log(`\nWaiting for confirmation (up to ${Math.round(opts.timeoutMs / 1000)}s)…`);
  const done = new Set<string>();
  for (let waited = 0; ; waited += opts.pollMs) {
    for (const s of submitted) {
      if (done.has(s.hash)) continue;
      let ok = false;
      try { ok = (await deps.txStatus(s.hash)).confirmed; } catch { /* retry next poll */ }
      if (ok) { done.add(s.hash); log(`  confirmed ${s.role}: ${s.hash}`); }
    }
    if (done.size === submitted.length) break;
    if (waited >= opts.timeoutMs) {
      log(`\nTimed out. Not confirmed yet: ${submitted.filter((s) => !done.has(s.hash)).map((s) => s.hash).join(", ")}\nDo NOT resend. Re-run \`npm run cardano:prepare\`; it waits for these first.`);
      return 2;
    }
    await deps.sleep(opts.pollMs);
  }

  // 6. verify by re-assessing (the indexer can lag a few seconds)
  let allReady = false;
  for (let i = 0; i < 6 && !allReady; i++) {
    if (i) await deps.sleep(opts.pollMs);
    const now = await Promise.all(opts.roles.map(async (role) => ({ role, a: assessPrep(await deps.utxos(role), opts.policyFor(role)) })));
    allReady = now.every((x) => x.a.status === "ready");
    if (allReady) for (const { role, a } of now) if (a.status === "ready") log(`  ${role.padEnd(11)} ready   collateral ${ref(a.collateral)}, spend ${ref(a.spend)}`);
  }
  if (!allReady) { log("\nConfirmed, but the new UTxOs are not visible yet. Re-run `npm run cardano:prepare -- --dry-run` shortly."); return 2; }
  for (const sub of submitted) delete pending[sub.role];
  deps.pending.write(pending);
  log("\nAll requested wallets are ready.");
  return blocked ? 1 : 0;
}
