// Pure planning logic for topping up the five development wallets from each other.
// No network, no keys: it takes balances in and returns a plan, so it is easy to test.
//
// Why these defaults (all tADA, all overridable by CLI flags):
//   transfer 15    what an unfunded wallet receives (user-specified)
//   minOperating 10  below this a wallet is "unfunded". Covers 5 ADA collateral for
//                    script txs + a few fees; the estate also locks ~2-3 ADA in the passport output
//   collateral 5   Mesh's default collateral; a wallet needs one pure-ADA UTxO >= this
//   donorReserve 20  a donor must still hold this much AFTER paying, i.e. 2x minOperating, so
//                    funding others never leaves the donor short for its own mint/checkpoint
//   feeBuffer 0.5  upper bound for one batched funding tx (real fee is ~0.17-0.3)

import { ROLES, type RoleName } from "./script";

export const ADA = 1_000_000n;

export type FundingPolicy = {
  transferLovelace: bigint;
  minOperatingLovelace: bigint;
  collateralLovelace: bigint;
  donorReserveLovelace: bigint;
  feeBufferLovelace: bigint;
};

export const DEFAULT_POLICY: FundingPolicy = {
  transferLovelace: 15n * ADA,
  minOperatingLovelace: 10n * ADA,
  collateralLovelace: 5n * ADA,
  donorReserveLovelace: 20n * ADA,
  feeBufferLovelace: ADA / 2n,
};

export type WalletBalance = {
  role: RoleName;
  address: string;
  lovelace: bigint;
  utxoCount: number;
  /** Largest UTxO that holds only ADA (usable as collateral). */
  largestPureAdaUtxo: bigint;
};

export type WalletStatus = "funded" | "needs-funding" | "donor";

export type WalletAssessment = WalletBalance & {
  status: WalletStatus;
  /** What this wallet could pay out while keeping the donor reserve (0 if none). */
  spendableLovelace: bigint;
  /** Why a wallet needs funding, for display. */
  reason?: string;
};

export type PlannedOutput = { to: RoleName; address: string; lovelace: bigint };
export type PlannedTransfer = { from: RoleName; fromAddress: string; outputs: PlannedOutput[] };

export type FundingPlan = {
  assessments: WalletAssessment[];
  transfers: PlannedTransfer[];
  /** Wallets that need funding but no donor can afford it. */
  unfundable: RoleName[];
};

export function validatePolicy(p: FundingPolicy): void {
  if (p.transferLovelace < 5n * ADA) throw new Error("transfer amount must be at least 5 tADA (collateral + fees)");
  if (p.transferLovelace > 500n * ADA) throw new Error("transfer amount above 500 tADA is not allowed for a dev utility");
  if (p.donorReserveLovelace < p.minOperatingLovelace) throw new Error("donor reserve must be at least the minimum operating balance");
  if (p.minOperatingLovelace < p.collateralLovelace) throw new Error("minimum operating balance must cover collateral");
}

const spendable = (b: WalletBalance, p: FundingPolicy): bigint => {
  const s = b.lovelace - p.donorReserveLovelace - p.feeBufferLovelace;
  return s > 0n ? s : 0n;
};

export function assess(b: WalletBalance, p: FundingPolicy): WalletAssessment {
  let reason: string | undefined;
  if (b.lovelace < p.minOperatingLovelace) reason = "balance below minimum";
  else if (b.largestPureAdaUtxo < p.collateralLovelace) reason = "no pure-ADA UTxO big enough for collateral";
  const spend = spendable(b, p);
  const status: WalletStatus = reason ? "needs-funding" : spend >= p.transferLovelace ? "donor" : "funded";
  return { ...b, status, spendableLovelace: reason ? 0n : spend, reason };
}

/**
 * Greedy plan: wallets that need funding (in role order) each get `transferLovelace`
 * from the richest donor that can still afford it. One batched transaction per donor.
 */
export function planFunding(balances: WalletBalance[], policy: FundingPolicy = DEFAULT_POLICY): FundingPlan {
  validatePolicy(policy);
  const byRole = new Map(balances.map((b) => [b.role, b]));
  for (const r of ROLES) if (!byRole.has(r)) throw new Error(`missing balance for ${r}`);

  const assessments = ROLES.map((r) => assess(byRole.get(r)!, policy));
  const needy = assessments.filter((a) => a.status === "needs-funding");
  const donors = assessments
    .filter((a) => a.status === "donor")
    .sort((a, b) => (a.spendableLovelace === b.spendableLovelace ? 0 : a.spendableLovelace > b.spendableLovelace ? -1 : 1));

  const remaining = new Map(donors.map((d) => [d.role, d.spendableLovelace]));
  const transfers = new Map<RoleName, PlannedTransfer>();
  const unfundable: RoleName[] = [];

  for (const n of needy) {
    const donor = donors.find((d) => remaining.get(d.role)! >= policy.transferLovelace);
    if (!donor) {
      unfundable.push(n.role);
      continue;
    }
    remaining.set(donor.role, remaining.get(donor.role)! - policy.transferLovelace);
    const t = transfers.get(donor.role) ?? { from: donor.role, fromAddress: donor.address, outputs: [] };
    t.outputs.push({ to: n.role, address: n.address, lovelace: policy.transferLovelace });
    transfers.set(donor.role, t);
  }
  return { assessments, transfers: [...transfers.values()], unfundable };
}

// ---- formatting ------------------------------------------------------------

/** 1234567n -> "1.234567" (exact, no floating point). */
export function fmtAda(lovelace: bigint): string {
  const neg = lovelace < 0n;
  const v = neg ? -lovelace : lovelace;
  const whole = (v / ADA).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${whole}.${(v % ADA).toString().padStart(6, "0")}`;
}

export const parseAdaToLovelace = (s: string): bigint => {
  if (!/^\d+(\.\d{1,6})?$/.test(s.trim())) throw new Error(`"${s}" is not a valid ADA amount`);
  const [w, f = ""] = s.trim().split(".");
  return BigInt(w) * ADA + BigInt(f.padEnd(6, "0"));
};
