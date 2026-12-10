// Schema v2 negative proofs against the REAL chain's evaluator. EVALUATION ONLY: this module builds a transaction,
// asks the evaluator whether the real validator accepts it, and throws the bytes away. It has no signing or
// submission code, never receives a mnemonic, and cannot burn collateral.
//
// A refusal is evidence only when (a) the untampered control was ACCEPTED and (b) the refusal is a genuine script
// failure, not a missing input or a network error. The expected outcome of every case is computed in advance by the
// TypeScript rule mirror (v2/rules.ts, which tests/cardano/buildersV2.test.ts proves equals the validator), so the
// proof says "the chain's validator agrees with the specification on every case", not just "it refused some things".
import { MeshTxBuilder, resolveSlotNo, type IEvaluator, type Protocol, type UTxO } from "@meshsdk/core";
import { advanceRedeemer, dataToCbor } from "../codecs";
import { estimateLockedLovelace, lovelaceOf } from "../mintTx";
import type { Registry } from "../script";
import { classifyEvaluationError, type Outcome } from "../tamperTx";
import { decodeLotDatumV2 } from "./codecs";
import { caseDatumCbor, type MutationCase } from "./mutations";
import { transitionProblems } from "./rules";
import type { LotDatumV2 } from "./types";

/** A wallet that supplies inputs only (collateral, fee, change). Its keys are never needed: nothing is signed. */
export type Funder = { address: string; collateral: UTxO; spendable: UTxO[] };

export type NegativeEnvV2 = {
  appliedCode: string;
  policyId: string;
  scriptAddress: string;
  registry: Registry;
  /** the lot's current script UTxO (real, on chain) */
  lot: UTxO;
  funder: Funder;
  evaluator: IEvaluator;
  costModels: number[][];
  protocol?: Partial<Protocol>;
  coinsPerUtxoByte?: bigint;
  nowMs?: number;
};

export type CaseVerdict = "PASS" | "FAIL" | "INCONCLUSIVE";
export type CaseResultV2 = { id: string; group: MutationCase["group"]; label: string; expect: "accepted" | "refused"; outcome: Outcome; verdict: CaseVerdict };

export function oldDatumOf(env: Pick<NegativeEnvV2, "lot">): LotDatumV2 {
  if (!env.lot.output.plutusData) throw new Error("the lot UTxO has no inline datum");
  return decodeLotDatumV2(env.lot.output.plutusData);
}

/** What the specification says the validator must do with this case. */
export const expectedOutcome = (env: NegativeEnvV2, c: MutationCase): "accepted" | "refused" =>
  transitionProblems(env.registry, oldDatumOf(env), c.next, [c.signerPkh]).length === 0 ? "accepted" : "refused";

const trim = (m: string) => m.replace(/\b[0-9a-f]{64,}\b/gi, "<hex>").replace(/\s+/g, " ").slice(0, 280);

/** Builds the case's transaction (nothing is ever signed) and asks the evaluator. */
export async function evaluateMutation(env: NegativeEnvV2, c: MutationCase): Promise<CaseResultV2> {
  const expect = expectedOutcome(env, c);
  let outcome: Outcome;
  try {
    const old = oldDatumOf(env);
    const datumCbor = caseDatumCbor(c);
    const locked = [lovelaceOf(env.lot), estimateLockedLovelace(datumCbor, env.coinsPerUtxoByte)].reduce((a, b) => (a > b ? a : b));
    const ttl = Number(resolveSlotNo("preprod", (env.nowMs ?? Date.now()) + 2 * 3600 * 1000));
    const b = new MeshTxBuilder({ evaluator: env.evaluator });
    b.setCostModels(env.costModels);
    if (env.protocol) b.protocolParams(env.protocol);
    const { lot, funder } = env;
    b.spendingPlutusScriptV3()
      .txIn(lot.input.txHash, lot.input.outputIndex, lot.output.amount, lot.output.address, 0)
      .txInInlineDatumPresent()
      .txInRedeemerValue(dataToCbor(advanceRedeemer()), "CBOR")
      .txInScript(env.appliedCode)
      .txOut(env.scriptAddress, [{ unit: env.policyId + old.lotName, quantity: "1" }, { unit: "lovelace", quantity: locked.toString() }])
      .txOutInlineDatumValue(datumCbor, "CBOR")
      .requiredSignerHash(c.signerPkh)
      .txInCollateral(funder.collateral.input.txHash, funder.collateral.input.outputIndex, funder.collateral.output.amount, funder.collateral.output.address)
      .invalidHereafter(ttl)
      .changeAddress(funder.address)
      .selectUtxosFrom(funder.spendable);
    await b.complete(); // evaluates; throws if the script refuses. The bytes are dropped on purpose.
    outcome = { kind: "accepted" };
  } catch (e) {
    const m = String((e as Error)?.message ?? e);
    outcome = classifyEvaluationError(m) === "validator" ? { kind: "refused-by-validator", detail: trim(m) } : { kind: "inconclusive", detail: trim(m) };
  }
  const verdict: CaseVerdict =
    outcome.kind === "inconclusive" ? "INCONCLUSIVE"
    : expect === "accepted" ? (outcome.kind === "accepted" ? "PASS" : "FAIL")
    : (outcome.kind === "refused-by-validator" ? "PASS" : "FAIL");
  return { id: c.id, group: c.group, label: c.label, expect, outcome, verdict };
}

export type ProofReportV2 = {
  results: CaseResultV2[];
  /** the control (the valid next checkpoint) was accepted by the real validator; null when there is no control (terminal lot) */
  controlOk: boolean | null;
  accepted: number;
  refused: number;
  fail: number;
  inconclusive: number;
  /** proof holds: control accepted (if any), no FAIL, no INCONCLUSIVE, and at least one refusal */
  ok: boolean;
};

export function summarize(results: CaseResultV2[]): ProofReportV2 {
  const control = results.find((r) => r.group === "control");
  const controlOk = control ? control.verdict === "PASS" && control.outcome.kind === "accepted" : null;
  const fail = results.filter((r) => r.verdict === "FAIL").length;
  const inconclusive = results.filter((r) => r.verdict === "INCONCLUSIVE").length;
  const refused = results.filter((r) => r.outcome.kind === "refused-by-validator").length;
  const accepted = results.filter((r) => r.outcome.kind === "accepted").length;
  return { results, controlOk, accepted, refused, fail, inconclusive, ok: controlOk !== false && fail === 0 && inconclusive === 0 && refused > 0 };
}

/** Runs every case, the control first. A pause between cases keeps the evaluator inside its rate limit. */
export async function runNegativeProofsV2(env: NegativeEnvV2, cases: MutationCase[], opts: { pauseMs?: number; onResult?: (r: CaseResultV2) => void; sleep?: (ms: number) => Promise<void> } = {}): Promise<ProofReportV2> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const results: CaseResultV2[] = [];
  for (const c of cases) {
    const r = await evaluateMutation(env, c);
    results.push(r);
    opts.onResult?.(r);
    if (opts.pauseMs) await sleep(opts.pauseMs);
  }
  return summarize(results);
}
