// Decides whether a wallet's UTxOs are shaped for script transactions, and if not, how to split
// them. Pure: no network, no files.
//
// Why: a script transaction needs a collateral input (pure ADA, forfeited if the script fails)
// that the transaction does NOT spend. A wallet with one big UTxO cannot do that, and putting
// thousands of tADA at risk as collateral is wrong anyway. So we carve a small collateral UTxO
// out of the big one; the remainder (the change output) becomes the seed / fee UTxO.

import type { UTxO } from "@meshsdk/core";
import { MINT_LIMITS, ADA, isPureAda, lovelaceOf } from "./mintTx";

export type PrepPolicy = {
  /** size of the collateral UTxO we create */
  collateralLovelace: bigint;
  minCollateralLovelace: bigint;
  maxCollateralLovelace: bigint;
  /** the other pure-ADA UTxO a transaction will spend (seed for the mint, fee input later) */
  minSpendLovelace: bigint;
  /** headroom for the splitting transaction's own fee */
  feeBufferLovelace: bigint;
};

export const ESTATE_PREP: PrepPolicy = {
  collateralLovelace: 5n * ADA,
  minCollateralLovelace: MINT_LIMITS.minCollateralLovelace,
  maxCollateralLovelace: MINT_LIMITS.maxCollateralLovelace,
  minSpendLovelace: MINT_LIMITS.minSeedLovelace,
  feeBufferLovelace: 1n * ADA,
};
/** Factory / broker / auctioneer / exporter only sign checkpoint transactions, which need less. */
export const CHECKPOINT_PREP: PrepPolicy = { ...ESTATE_PREP, minSpendLovelace: 4n * ADA };

export function validatePrepPolicy(p: PrepPolicy): void {
  if (p.minCollateralLovelace <= 0n || p.collateralLovelace < p.minCollateralLovelace || p.collateralLovelace > p.maxCollateralLovelace)
    throw new Error("collateral target must lie between the minimum and maximum collateral size");
  if (p.minSpendLovelace <= 0n || p.feeBufferLovelace <= 0n) throw new Error("spend minimum and fee buffer must be positive");
}

export type PrepAssessment =
  | { status: "ready"; collateral: UTxO; spend: UTxO }
  | { status: "split"; source: UTxO; collateralLovelace: bigint; reason: string }
  | { status: "blocked"; reason: string };

const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;
const byAsc = (a: UTxO, b: UTxO) => (lovelaceOf(a) < lovelaceOf(b) ? -1 : lovelaceOf(a) > lovelaceOf(b) ? 1 : ref(a).localeCompare(ref(b)));

export function assessPrep(utxos: UTxO[], policy: PrepPolicy): PrepAssessment {
  validatePrepPolicy(policy);
  const pure = utxos.filter(isPureAda).sort(byAsc);

  // smallest UTxO that is a valid collateral
  const collateral = pure.find((u) => lovelaceOf(u) >= policy.minCollateralLovelace && lovelaceOf(u) <= policy.maxCollateralLovelace);
  if (collateral) {
    const spend = [...pure].reverse().find((u) => ref(u) !== ref(collateral) && lovelaceOf(u) >= policy.minSpendLovelace);
    if (spend) return { status: "ready", collateral, spend };
    return { status: "blocked", reason: `a collateral UTxO exists, but no other pure-ADA UTxO holds at least ${policy.minSpendLovelace / ADA} tADA to spend. Fund this wallet.` };
  }

  // no collateral-sized UTxO: split one off the largest pure-ADA UTxO, if it can also leave a spendable remainder
  const need = policy.collateralLovelace + policy.minSpendLovelace + policy.feeBufferLovelace;
  const source = [...pure].reverse()[0];
  if (!source) return { status: "blocked", reason: "no pure-ADA UTxO at this address. Fund this wallet." };
  if (lovelaceOf(source) < need)
    return { status: "blocked", reason: `the largest pure-ADA UTxO has ${lovelaceOf(source)} lovelace; splitting needs at least ${need} (${policy.collateralLovelace / ADA} collateral + ${policy.minSpendLovelace / ADA} to spend + fee). Fund this wallet.` };
  return { status: "split", source, collateralLovelace: policy.collateralLovelace, reason: "no UTxO of collateral size" };
}
