// Orchestration for `npm run cardano:fund`, with every side effect injected so it can be
// tested against a fake chain. Exit codes: 0 done and verified; 1 nothing was submitted
// (error, declined, nothing to do); 2 something was submitted but is not fully verified.
import { DEFAULT_POLICY, fmtAda, parseAdaToLovelace, planFunding, type FundingPlan, type FundingPolicy, type PlannedTransfer, type WalletBalance } from "../../src/lib/cardano/funding";
import type { RoleName } from "../../src/lib/cardano/script";
import { balanceTable, shortAddr } from "./chain";

export type Prepared = { signedTx: string; txHash: string; fee: bigint };
export type TxStatus = { confirmed: boolean; block?: string; fee?: bigint };

export interface FundingDeps {
  fetchBalances(): Promise<WalletBalance[]>;
  txStatus(txHash: string): Promise<TxStatus>;
  /** Loads the donor wallet, checks its address, builds and signs. Must NOT submit. */
  prepare(t: PlannedTransfer): Promise<Prepared>;
  submit(signedTx: string): Promise<string>;
  confirm(prompt: string): Promise<boolean>;
  pending: { read(): string[]; write(hashes: string[]): void };
  log(line: string): void;
  sleep(ms: number): Promise<void>;
}

export type RunOptions = { policy: FundingPolicy; dryRun: boolean; ignorePending: boolean; timeoutMs: number; pollMs: number };

export function policyFromArgs(argv: string[]): FundingPolicy {
  const get = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const p = { ...DEFAULT_POLICY };
  const amount = get("amount"), min = get("min"), reserve = get("reserve");
  if (amount) p.transferLovelace = parseAdaToLovelace(amount);
  if (min) p.minOperatingLovelace = parseAdaToLovelace(min);
  if (reserve) p.donorReserveLovelace = parseAdaToLovelace(reserve);
  return p;
}

const sumTo = (t: PlannedTransfer) => t.outputs.reduce((s, o) => s + o.lovelace, 0n);

function describePlan(plan: FundingPlan, policy: FundingPolicy, balances: WalletBalance[]): string[] {
  const L: string[] = [];
  const bal = new Map(balances.map((b) => [b.role, b.lovelace]));
  L.push(`Policy: top up wallets below ${fmtAda(policy.minOperatingLovelace)} tADA (or without a ${fmtAda(policy.collateralLovelace)} tADA collateral UTxO) with ${fmtAda(policy.transferLovelace)} tADA;`);
  L.push(`        a donor keeps at least ${fmtAda(policy.donorReserveLovelace)} tADA after paying (fees included).`);
  if (plan.transfers.length === 0) { L.push("\nNo transfers proposed."); return L; }
  L.push("\nPROPOSED TRANSFERS (Cardano Preprod, test ADA)");
  plan.transfers.forEach((t, i) => {
    const total = sumTo(t);
    L.push(`\n  tx ${i + 1}: from ${t.from} (${shortAddr(t.fromAddress)})`);
    for (const o of t.outputs) L.push(`     -> ${o.to.padEnd(10)} ${fmtAda(o.lovelace).padStart(12)} tADA  ${shortAddr(o.address)}`);
    const before = bal.get(t.from)!;
    L.push(`     total ${fmtAda(total)} + fee (est. <= ${fmtAda(policy.feeBufferLovelace)}); ${t.from} keeps >= ${fmtAda(before - total - policy.feeBufferLovelace)} tADA`);
  });
  return L;
}

export async function runFunding(deps: FundingDeps, opts: RunOptions): Promise<0 | 1 | 2> {
  const log = deps.log;
  const policy = opts.policy;

  // 0. Never plan on top of an earlier transfer that has not confirmed yet.
  const pend = deps.pending.read();
  if (pend.length) {
    const st = await Promise.all(pend.map((h) => deps.txStatus(h)));
    const unconfirmed = pend.filter((_, i) => !st[i].confirmed);
    if (unconfirmed.length) {
      log(`Earlier funding transaction(s) are not confirmed yet:\n  ${unconfirmed.join("\n  ")}`);
      if (!opts.ignorePending) { log("Wait for them (check the Preprod explorer), then re-run. Use --ignore-pending only if you are sure they failed."); return 1; }
      log("--ignore-pending given: continuing anyway.");
    } else deps.pending.write([]);
  }

  // 1. Balances + plan
  const before = await deps.fetchBalances();
  const plan = planFunding(before, policy);
  const stat = new Map(plan.assessments.map((a) => [a.role, a]));
  log("\nBALANCES");
  log(balanceTable(before, (r) => { const a = stat.get(r.role)!; return a.status === "needs-funding" ? `NEEDS FUNDING (${a.reason})` : a.status === "donor" ? `ok, can donate up to ${fmtAda(a.spendableLovelace)}` : "ok"; }));
  describePlan(plan, policy, before).forEach(log);
  if (plan.unfundable.length) log(`\nCannot fund (no donor has enough spare tADA): ${plan.unfundable.join(", ")}. Use the faucet again later for these.`);

  if (opts.dryRun) { log("\nDry run: nothing was signed or submitted."); return 0; }
  if (plan.transfers.length === 0) { log(plan.unfundable.length ? "\nNothing can be funded from the current balances." : "\nAll wallets already have enough funds."); return plan.unfundable.length ? 1 : 0; }

  // 2. Confirmation
  const n = plan.transfers.length;
  if (!(await deps.confirm(`\nType "fund" to sign and submit ${n} transaction${n > 1 ? "s" : ""} on Preprod (anything else cancels): `))) { log("Cancelled. Nothing was submitted."); return 1; }

  // 3. Preflight: build and sign everything BEFORE submitting anything.
  const prepared: { t: PlannedTransfer; p: Prepared }[] = [];
  try {
    for (const t of plan.transfers) {
      const p = await deps.prepare(t);
      if (p.fee > policy.feeBufferLovelace) throw new Error(`fee ${fmtAda(p.fee)} tADA for ${t.from} exceeds the ${fmtAda(policy.feeBufferLovelace)} tADA safety buffer`);
      prepared.push({ t, p });
    }
  } catch (e) { log(`\nAborted before submitting anything: ${(e as Error).message}`); return 1; }

  // 4. Submit; record hashes immediately so a crash can never lead to a blind re-send.
  const hashes: string[] = [];
  try {
    for (const { t, p } of prepared) {
      const h = await deps.submit(p.signedTx);
      if (h !== p.txHash) log(`Note: provider returned ${h}, expected ${p.txHash}`);
      hashes.push(h);
      deps.pending.write([...pend, ...hashes]);
      log(`Submitted ${t.from} -> ${t.outputs.map((o) => o.to).join(", ")}: ${h}`);
    }
  } catch (e) {
    log(`\nSubmission failed after ${hashes.length}/${prepared.length} transaction(s): ${(e as Error).message}`);
    if (hashes.length) log("Submitted hashes are saved; re-running will wait for them before planning again.");
    return hashes.length ? 2 : 1;
  }

  // 5. Wait for confirmations
  log(`\nWaiting for confirmation (up to ${Math.round(opts.timeoutMs / 1000)}s)…`);
  const fees = new Map<string, bigint>(prepared.map(({ p }) => [p.txHash, p.fee]));
  const done = new Set<string>();
  for (let waited = 0; ; waited += opts.pollMs) {
    for (const h of hashes) {
      if (done.has(h)) continue;
      let s: TxStatus = { confirmed: false };
      try { s = await deps.txStatus(h); } catch { /* transient: retry next poll */ }
      if (s.confirmed) { done.add(h); if (s.fee !== undefined) fees.set(h, s.fee); log(`  confirmed ${h}${s.block ? ` (block ${s.block})` : ""}`); }
    }
    if (done.size === hashes.length) break;
    if (waited >= opts.timeoutMs) {
      log(`\nTimed out. Not confirmed yet: ${hashes.filter((h) => !done.has(h)).join(", ")}\nDo NOT resend. They may still confirm; re-run \`npm run cardano:balances\` in a few minutes.`);
      return 2;
    }
    await deps.sleep(opts.pollMs);
  }

  // 6. Verify balances (the indexer can lag a few seconds behind the tx)
  const recipients = prepared.flatMap(({ t }) => t.outputs);
  const was = new Map<RoleName, bigint>(before.map((b) => [b.role, b.lovelace]));
  let after = before, ok = false;
  for (let i = 0; i < 6 && !ok; i++) {
    if (i) await deps.sleep(opts.pollMs);
    after = await deps.fetchBalances();
    const now = new Map(after.map((b) => [b.role, b.lovelace]));
    ok = recipients.every((o) => now.get(o.to)! >= was.get(o.to)! + o.lovelace);
  }
  log("\nBALANCES AFTER");
  log(balanceTable(after, undefined, was));
  const now = new Map(after.map((b) => [b.role, b.lovelace]));
  for (const { t, p } of prepared) {
    const expected = was.get(t.from)! - sumTo(t) - (fees.get(p.txHash) ?? p.fee);
    if (now.get(t.from) !== expected) log(`Note: ${t.from} ended at ${fmtAda(now.get(t.from)!)} instead of ${fmtAda(expected)} (other activity on that address?)`);
  }
  if (!ok) { log("\nA confirmed transfer is not visible in the recipient balance yet. Re-run `npm run cardano:balances` shortly."); return 2; }
  deps.pending.write([]);
  log("\nAll transfers confirmed and verified.");
  return 0;
}
