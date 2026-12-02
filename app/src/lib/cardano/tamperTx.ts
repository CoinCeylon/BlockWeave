// D5: negative proofs. Builds deliberately WRONG checkpoint transactions and asks an evaluator
// (the chain's own, or Scalus offline) whether the real validator accepts them. The transaction is
// only ever EVALUATED: this module never signs and never returns the transaction bytes, so nothing
// here can be submitted and no collateral can be burned.
//
// Every case differs from the valid checkpoint by ONE deliberate defect, and every stage also gets an
// untampered CONTROL that must be accepted. A refusal only counts as evidence when the control passes
// and the refusal is a genuine script failure (not a missing input, a bad address, a harness error).
// The contract and datum schema are untouched.

import { MeshTxBuilder, byteString, conStr0, conStr1, integer, type IEvaluator, type Protocol, type UTxO } from "@meshsdk/core";
import { nextDatum, nextStageOf, roleForStage } from "./advanceTx";
import { advanceRedeemer, dataToCbor, stageData, utf8Hex, type LotDatumFields } from "./codecs";
import { ROLES, type RoleName } from "./script";
import { STAGES, type Stage } from "../types";

export type Actor = {
  address: string;
  pkh: string;
  /** the actor's own prepared collateral UTxO (pure ADA, 5..10 tADA) */
  collateral: UTxO;
  /** pure-ADA UTxOs for fees, not including the collateral */
  spendable: UTxO[];
};

export type TamperContext = {
  appliedCode: string;
  policyId: string;
  scriptAddress: string;
  /** a real script address that is NOT this deployment's (from a different registry) */
  otherScriptAddress: string;
  /** the lot being attacked: its current script UTxO and decoded datum */
  lot: UTxO;
  datum: LotDatumFields;
  /** wallets that can act as signers; a case needing a missing role is skipped */
  actors: Partial<Record<RoleName, Actor>>;
  /** another lot at the script in the SAME stage (and so non-terminal), enabling the two-script-inputs case */
  secondLot?: { utxo: UTxO; datum: LotDatumFields };
  evaluator: IEvaluator;
  costModels: number[][];
  protocol?: Partial<Protocol>;
};

export type Spec = {
  /** datum on the continuing output (default: the valid next datum) */
  to?: LotDatumFields;
  signer: RoleName;
  outAddress?: string;
  keepNft?: boolean;
  noOutput?: boolean;
  twoOutputs?: boolean;
  secondLot?: boolean;
  noDatum?: boolean;
};

export type Group = "control" | "wrong-role" | "wrong-order" | "origin" | "sale" | "output-shape" | "double-input" | "terminal";

export type TamperCase = {
  id: string;
  group: Group;
  label: string;
  /** "accepted" only for the control */
  expect: "accepted" | "refused";
  spec: Spec;
};

const NEG_SALE = { winner: "negative-test", priceLkr: 1, auctionId: "negative-test" };

/**
 * Datum CBOR WITHOUT the off-chain guards in codecs.ts (which refuse e.g. a non-positive price), so the
 * negatives exercise the VALIDATOR's own rules instead of stopping at our encoder.
 */
export function looseDatumCbor(d: LotDatumFields): string {
  const sale = d.sale === null ? conStr1([]) : conStr0([conStr0([byteString(utf8Hex(d.sale.winner)), integer(d.sale.priceLkr), byteString(utf8Hex(d.sale.auctionId))])]);
  return dataToCbor(
    conStr0([
      byteString(d.lotName), byteString(d.estate), byteString(utf8Hex(d.region)), byteString(utf8Hex(d.grade)),
      integer(d.weightKg), integer(d.harvestDate), stageData(d.stage), byteString(d.holder), byteString(utf8Hex(d.note)), sale,
    ]),
  );
}

const refs = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;

/** The cases that apply to this lot's current stage. Cases whose signer wallet is unavailable are listed in `skipped`. */
export function casesFor(ctx: TamperContext): { cases: TamperCase[]; skipped: { id: string; why: string }[] } {
  const old = ctx.datum;
  const S = old.stage;
  const N = nextStageOf(S);
  const pkh = (r: RoleName) => ctx.actors[r]?.pkh ?? "00".repeat(28);
  const all: TamperCase[] = [];
  const add = (id: string, group: Group, label: string, spec: Spec, expect: TamperCase["expect"] = "refused") => all.push({ id, group, label, expect, spec });

  if (!N) {
    // terminal: there is no valid next step, so there is no control, and every attempt must be refused
    add("terminal-reexport", "terminal", "Exported is terminal: the exporter cannot export it again", { to: { ...old }, signer: "exporter" });
    add("terminal-reopen", "terminal", "Exported is terminal: the estate cannot reopen it as Harvested", { to: { ...old, stage: "Harvested", holder: pkh("estate") }, signer: "estate" });
  } else {
    const R = roleForStage(N);
    const good = nextDatum(old, pkh(R), { note: "negative-test", sale: N === "Sold" ? NEG_SALE : undefined });
    const idx = STAGES.indexOf(S);

    add("control", "control", `control: the valid ${S} -> ${N} checkpoint signed by the ${R}`, { signer: R }, "accepted");

    // wrong role
    for (const W of ROLES.filter((r) => r !== R))
      add(`wrong-role-${W}`, "wrong-role", `the ${W} signs and holds the ${R}'s step`, { to: { ...good, holder: pkh(W) }, signer: W });
    const W0 = ROLES.filter((r) => r !== R)[0];
    add("wrong-role-signer-only", "wrong-role", `datum names the ${R} but the ${W0} signs`, { signer: W0 });

    // wrong order
    const NN = idx + 2 < STAGES.length ? STAGES[idx + 2] : null;
    if (NN) add("skip-stage", "wrong-order", `skips a stage (${S} -> ${NN})`, { to: { ...old, stage: NN, holder: pkh(roleForStage(NN)), note: "negative-test" }, signer: roleForStage(NN) });
    add("no-movement", "wrong-order", `no movement (${S} stays ${S})`, { to: { ...old, holder: pkh(R), note: "negative-test" }, signer: R });
    if (idx >= 1) {
      const P: Stage = STAGES[idx - 1];
      add("backwards", "wrong-order", `goes backwards (${S} -> ${P})`, { to: { ...old, stage: P, holder: pkh(roleForStage(P)), note: "negative-test" }, signer: roleForStage(P) });
    }

    // origin fields, otherwise a perfectly valid checkpoint
    add("edit-region", "origin", "edits the region", { to: { ...good, region: "Tampered" }, signer: R });
    add("edit-grade", "origin", "edits the grade", { to: { ...good, grade: "TAMPERED" }, signer: R });
    add("edit-weight", "origin", "changes the weight", { to: { ...good, weightKg: old.weightKg + 1 }, signer: R });
    add("edit-harvest-date", "origin", "edits the harvest date", { to: { ...good, harvestDate: old.harvestDate + 86_400_000 }, signer: R });
    add("edit-estate", "origin", "swaps the estate", { to: { ...good, estate: pkh(R) }, signer: R });
    add("edit-lot-name", "origin", "renames the lot inside the datum", { to: { ...good, lotName: "ee".repeat(32) }, signer: R });

    // the sale
    if (N === "Sold") {
      add("sold-no-sale", "sale", "Sold with no sale recorded", { to: { ...good, sale: null }, signer: R });
      add("sold-zero-price", "sale", "Sold with a zero price", { to: { ...good, sale: { ...NEG_SALE, priceLkr: 0 } }, signer: R });
      add("sold-negative-price", "sale", "Sold with a negative price", { to: { ...good, sale: { ...NEG_SALE, priceLkr: -5 } }, signer: R });
    } else if (S === "Sold") {
      add("rewrite-sale", "sale", "rewrites the recorded sale price at Exported", { to: { ...good, sale: { ...old.sale!, priceLkr: old.sale!.priceLkr + 1 } }, signer: R });
      add("erase-sale", "sale", "erases the recorded sale at Exported", { to: { ...good, sale: null }, signer: R });
    } else {
      add("sneak-sale", "sale", "sneaks a sale in before the Sold stage", { to: { ...good, sale: NEG_SALE }, signer: R });
    }

    // the shape of the outputs
    add("drop-nft", "output-shape", "continuing output without the NFT", { keepNft: false, signer: R });
    add("nft-to-wallet", "output-shape", "NFT sent to a wallet instead of back to the script", { outAddress: ctx.actors[R]?.address, signer: R });
    add("nft-other-script", "output-shape", "NFT sent to a different script address", { outAddress: ctx.otherScriptAddress, signer: R });
    add("no-continuing-output", "output-shape", "no continuing output at all", { noOutput: true, signer: R });
    add("two-continuing-outputs", "output-shape", "two outputs at the script address", { twoOutputs: true, signer: R });
    add("no-inline-datum", "output-shape", "continuing output without an inline datum", { noDatum: true, signer: R });

    // double satisfaction
    if (ctx.secondLot && ctx.secondLot.datum.stage === S && ctx.secondLot.datum.lotName !== old.lotName && refs(ctx.secondLot.utxo) !== refs(ctx.lot))
      add("two-script-inputs", "double-input", "two lots spent in one transaction", { secondLot: true, signer: R });
  }

  const skipped: { id: string; why: string }[] = [];
  const cases = all.filter((c) => {
    const a = ctx.actors[c.spec.signer];
    if (!a) { skipped.push({ id: c.id, why: `no prepared ${c.spec.signer} wallet` }); return false; }
    if (c.spec.outAddress === undefined && c.id === "nft-to-wallet") { skipped.push({ id: c.id, why: "no wallet address for the destination" }); return false; }
    return true;
  });
  return { cases, skipped };
}

/** Builds the tampered transaction. Resolves when the evaluator ACCEPTS it, rejects with the evaluator's message when it refuses. */
async function buildAndEvaluate(ctx: TamperContext, c: TamperCase): Promise<void> {
  const { spec } = c;
  const old = ctx.datum;
  const N = nextStageOf(old.stage);
  const signer = ctx.actors[spec.signer]!;
  const valid = N ? nextDatum(old, ctx.actors[roleForStage(N)]?.pkh ?? signer.pkh, { note: "negative-test", sale: N === "Sold" ? NEG_SALE : undefined }) : old;
  const to = spec.to ?? valid;
  const unit = ctx.policyId + old.lotName;
  const lovelace = "4000000";

  const b = new MeshTxBuilder({ evaluator: ctx.evaluator });
  b.setCostModels(ctx.costModels);
  if (ctx.protocol) b.protocolParams(ctx.protocol);
  const spend = (u: UTxO) =>
    b.spendingPlutusScriptV3().txIn(u.input.txHash, u.input.outputIndex, u.output.amount, u.output.address, 0)
      .txInInlineDatumPresent().txInRedeemerValue(dataToCbor(advanceRedeemer()), "CBOR").txInScript(ctx.appliedCode);
  spend(ctx.lot);
  if (spec.secondLot && ctx.secondLot) spend(ctx.secondLot.utxo);

  const out = (addr: string, name: string, d: LotDatumFields, withNft: boolean) => {
    b.txOut(addr, [...(withNft ? [{ unit: ctx.policyId + name, quantity: "1" }] : []), { unit: "lovelace", quantity: lovelace }]);
    if (!spec.noDatum) b.txOutInlineDatumValue(looseDatumCbor(d), "CBOR");
  };
  if (!spec.noOutput) {
    out(spec.outAddress ?? ctx.scriptAddress, old.lotName, to, spec.keepNft !== false);
    if (spec.twoOutputs) out(ctx.scriptAddress, old.lotName, to, false);
    if (spec.secondLot && ctx.secondLot) {
      const sn = nextStageOf(ctx.secondLot.datum.stage);
      const sd = sn ? nextDatum(ctx.secondLot.datum, signer.pkh, { note: "negative-test", sale: sn === "Sold" ? NEG_SALE : undefined }) : ctx.secondLot.datum;
      out(ctx.scriptAddress, ctx.secondLot.datum.lotName, sd, true);
    }
  }
  void unit;
  b.requiredSignerHash(signer.pkh)
    .txInCollateral(signer.collateral.input.txHash, signer.collateral.input.outputIndex, signer.collateral.output.amount, signer.collateral.output.address)
    .changeAddress(signer.address)
    .selectUtxosFrom(signer.spendable);
  await b.complete(); // evaluates; throws if the script refuses. The bytes are dropped on purpose.
}

export type EvalKind = "validator" | "ledger-or-harness";

/**
 * Tells a genuine script refusal from everything else. Anything that is not clearly a script
 * failure (a missing input, a bad address, an unreadable response, a network error) is NOT evidence.
 */
export function classifyEvaluationError(message: string): EvalKind {
  // Numbers inside the message (execution budgets, the transaction hex) must never be mistaken for error
  // codes, so they are removed before the "this is not evidence" patterns are applied.
  const text = message.replace(/\b[0-9a-f]{40,}\b/gi, " ").replace(/spent budget:\s*\{[^}]*\}/gi, " ");
  const notEvidence = /UnknownInputs|unknown input|BadInputs|not found|Unable to fetch|offline test tried|CannotCreateEvaluationContext|IncompatibleEra|Invalid address|deserial|decode|NoRedeemer|ExtraRedeemers|MissingRequiredRedeemers|ECONN|ETIMEDOUT|timed? ?out|rate limit|status code [45]\d\d|HTTP [45]\d\d/i;
  const scriptFailure = /Error evaluated|Builtin error|ScriptFailures|validatorFailed|ScriptFailed|ValidatorFailed|EvaluationFailure.*(?:Script|Plutus)/i;
  if (scriptFailure.test(text) && !notEvidence.test(text)) return "validator";
  return "ledger-or-harness";
}

export type Outcome =
  | { kind: "accepted" }
  | { kind: "refused-by-validator"; detail: string }
  | { kind: "inconclusive"; detail: string };

export type CaseResult = { id: string; group: Group; label: string; expect: TamperCase["expect"]; outcome: Outcome; verdict: "PASS" | "FAIL" | "INCONCLUSIVE" };

const trim = (m: string) => m.replace(/\b[0-9a-f]{64,}\b/gi, "<hex>").replace(/\s+/g, " ").slice(0, 280);

export async function evaluateCase(ctx: TamperContext, c: TamperCase): Promise<CaseResult> {
  let outcome: Outcome;
  try {
    await buildAndEvaluate(ctx, c);
    outcome = { kind: "accepted" };
  } catch (e) {
    const m = String((e as Error)?.message ?? e);
    outcome = classifyEvaluationError(m) === "validator" ? { kind: "refused-by-validator", detail: trim(m) } : { kind: "inconclusive", detail: trim(m) };
  }
  const verdict: CaseResult["verdict"] =
    c.expect === "accepted" ? (outcome.kind === "accepted" ? "PASS" : outcome.kind === "inconclusive" ? "INCONCLUSIVE" : "FAIL")
    : outcome.kind === "refused-by-validator" ? "PASS" : outcome.kind === "accepted" ? "FAIL" : "INCONCLUSIVE";
  return { id: c.id, group: c.group, label: c.label, expect: c.expect, outcome, verdict };
}

export type ProofReport = {
  stage: Stage;
  nextStage: Stage | null;
  results: CaseResult[];
  skipped: { id: string; why: string }[];
  /** true when the control was accepted (or there is no control because the lot is terminal) */
  controlOk: boolean;
  /** every tampered case was refused by the validator itself */
  allRefused: boolean;
  ok: boolean;
};

/** Runs every applicable case, control first. Evaluation only; nothing is signed or submitted. */
export async function runNegativeProofs(ctx: TamperContext, opts: { pauseMs?: number; onResult?: (r: CaseResult) => void } = {}): Promise<ProofReport> {
  const { cases, skipped } = casesFor(ctx);
  const results: CaseResult[] = [];
  for (const c of cases) {
    const r = await evaluateCase(ctx, c);
    results.push(r);
    opts.onResult?.(r);
    if (opts.pauseMs) await new Promise((res) => setTimeout(res, opts.pauseMs));
  }
  const nextStage = nextStageOf(ctx.datum.stage);
  const control = results.find((r) => r.group === "control");
  const controlOk = nextStage === null ? true : control?.verdict === "PASS";
  const tampered = results.filter((r) => r.group !== "control");
  const allRefused = tampered.length > 0 && tampered.every((r) => r.verdict === "PASS");
  return { stage: ctx.datum.stage, nextStage, results, skipped, controlOk, allRefused, ok: controlOk && allRefused };
}
