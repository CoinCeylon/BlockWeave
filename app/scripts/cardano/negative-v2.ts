// Schema v2 negative proofs against the REAL Preprod evaluator. EVALUATION ONLY: this command has no signing or
// submission code and never loads a mnemonic, so it cannot change the chain or burn collateral. For the lot's
// current stage it asks the chain's own evaluator about the valid next checkpoint (the CONTROL, which must be
// accepted) and about every deliberate defect (which must be refused by the validator). The expected outcome of
// each case comes from the TypeScript rule mirror, so a PASS also means "the chain agrees with the specification".
//
//   npm run cardano:negative-v2 -- --lot <64-hex>
// Flags: --no-write (do not save the evidence file)  --verbose (print the refusal text for every case)
// Run it once per stage (after the mint and after each checkpoint); on an Exported lot it proves the terminal rule.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isPureAda } from "../../src/lib/cardano/mintTx";
import { ROLES, type RoleName } from "../../src/lib/cardano/script";
import { assessPrep, CHECKPOINT_PREP, ESTATE_PREP } from "../../src/lib/cardano/utxoPrep";
import { roleForStage, nextStageOf } from "../../src/lib/cardano/advanceTx";
import { nextDatumV2, readLotUtxoV2 } from "../../src/lib/cardano/v2/advanceTx";
import { demoNextGroup } from "../../src/lib/cardano/v2/demoData";
import { mutationsForTransition, terminalMutations, type MutationCase } from "../../src/lib/cardano/v2/mutations";
import { runNegativeProofsV2, type CaseResultV2, type Funder } from "../../src/lib/cardano/v2/negativeProof";
import { redact } from "./chain";
import { flag, loadContextV2, logLine } from "./contextV2";
import { repoRoot } from "./paths";

const ref = (u: { input: { txHash: string; outputIndex: number } }) => `${u.input.txHash}#${u.input.outputIndex}`;
const GROUP_KEY = { Processed: "processing", Brokered: "brokerage", Sold: "sale", Exported: "export" } as const;

async function main() {
  const { has, get } = flag(process.argv.slice(2));
  const lotName = get("lot")?.trim().toLowerCase();
  if (!lotName || !/^[0-9a-f]{64}$/.test(lotName)) throw new Error("pass --lot <64-hex lot name>");
  const ctx = loadContextV2();
  const { cfg } = ctx;

  const holders = await ctx.reader.addressUtxosWithAsset(cfg.scriptAddress, cfg.policyId + lotName);
  if (holders.length !== 1) throw new Error(`expected exactly one UTxO holding the lot, found ${holders.length}`);
  const lot = holders[0];
  const { datum } = readLotUtxoV2(lot, cfg.policyId, cfg.scriptAddress);
  const to = nextStageOf(datum.stage);
  logLine(`\nLot ${lotName}\n  lot id ${datum.lotId}   stage ${datum.stage}   utxo ${ref(lot)}`);

  // the funder only supplies inputs for the evaluation: prefer the wallet that SHOULD sign this step
  const prefer: RoleName[] = to ? [roleForStage(to) as RoleName, ...ROLES] : [...ROLES];
  let funder: Funder | null = null;
  for (const role of prefer) {
    const utxos = await ctx.reader.addressUtxos(ctx.addresses[role]);
    const prep = assessPrep(utxos, role === "estate" ? ESTATE_PREP : CHECKPOINT_PREP);
    if (prep.status !== "ready") { logLine(`  ${role}: wallet not prepared (${prep.status}), trying another`); continue; }
    funder = { address: ctx.addresses[role], collateral: prep.collateral, spendable: utxos.filter((u) => isPureAda(u) && ref(u) !== ref(prep.collateral)) };
    logLine(`  inputs for the evaluation come from the ${role} wallet (nothing is signed)`);
    break;
  }
  if (!funder) throw new Error("no role wallet is prepared with a collateral UTxO and a fee UTxO; run the wallet preparation first");

  const strangerPkh = createHash("sha256").update("teatrail-negative-proof-v2-stranger").digest("hex").slice(0, 56);
  let cases: MutationCase[];
  if (to) {
    const next = await demoNextGroup(datum);
    if (!next) throw new Error("internal: no demo group for a non-terminal lot");
    const rolePkh = cfg.roles[roleForStage(to) as RoleName];
    const digest = createHash("sha256").update(`negative-v2-control:${lotName}:${to}`).digest("hex");
    const valid = nextDatumV2(datum, rolePkh, { digest, [GROUP_KEY[to as keyof typeof GROUP_KEY]]: next.group } as never);
    cases = mutationsForTransition({ old: datum, valid, signerPkh: rolePkh, roleKeys: cfg.roles, strangerPkh });
  } else {
    cases = terminalMutations(datum, cfg.roles, strangerPkh);
  }

  const { params, costModels } = await ctx.reader.protocolParams(); // strict: never falls back to default cost models
  logLine(`\nEvaluating ${cases.length} cases against the Preprod evaluator (nothing is signed or submitted)\n`);
  const line = (r: CaseResultV2) => logLine(`  ${r.verdict.padEnd(12)} expect ${r.expect.padEnd(8)} ${r.group.padEnd(12)} ${r.label}${r.verdict === "PASS" && !has("--verbose") ? "" : `\n               -> ${r.outcome.kind}${"detail" in r.outcome ? `: ${r.outcome.detail}` : ""}`}`);
  const report = await runNegativeProofsV2(
    {
      appliedCode: ctx.appliedCode, policyId: cfg.policyId, scriptAddress: cfg.scriptAddress,
      registry: { estate: [cfg.roles.estate], factory: [cfg.roles.factory], broker: [cfg.roles.broker], auctioneer: [cfg.roles.auctioneer], exporter: [cfg.roles.exporter] },
      lot, funder, evaluator: ctx.evaluator, costModels, protocol: params, coinsPerUtxoByte: BigInt(params.coinsPerUtxoSize ?? 4310),
    },
    cases,
    { pauseMs: 250, onResult: line },
  );

  const tampered = report.results.filter((r) => r.group !== "control");
  logLine(to
    ? `\nControl (the valid ${datum.stage} -> ${to} checkpoint): ${report.controlOk ? "ACCEPTED by the real validator" : "NOT ACCEPTED, so the refusals prove nothing"}`
    : `\n${datum.stage} is terminal: there is no valid next step, so there is no control`);
  logLine(`Accepted ${report.accepted}, refused by the validator ${report.refused}, wrong against the specification ${report.fail}, inconclusive ${report.inconclusive}`);
  logLine(`Cases that must be refused and were: ${tampered.filter((r) => r.expect === "refused" && r.verdict === "PASS").length} of ${tampered.filter((r) => r.expect === "refused").length}`);

  if (!has("--no-write")) {
    const dir = path.join(repoRoot(), "docs", "evidence");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `d9-negative-v2-${datum.stage.toLowerCase()}-${lotName.slice(0, 12)}.json`);
    fs.writeFileSync(file, JSON.stringify({
      generatedAt: new Date().toISOString(), network: "preprod", schemaVersion: 2,
      note: "evaluation only: nothing signed, nothing submitted, no collateral at risk; the expected outcome of each case is computed by the TypeScript rule mirror",
      policyId: cfg.policyId, scriptAddress: cfg.scriptAddress, lotName, lotUtxo: ref(lot), stage: datum.stage, nextStage: to,
      controlAccepted: report.controlOk, accepted: report.accepted, refused: report.refused, fail: report.fail, inconclusive: report.inconclusive,
      results: report.results.map((r) => ({ id: r.id, group: r.group, label: r.label, expect: r.expect, verdict: r.verdict, outcome: r.outcome.kind, detail: "detail" in r.outcome ? r.outcome.detail : undefined })),
    }, null, 2) + "\n");
    logLine(`Evidence saved: ${path.relative(repoRoot(), file)}`);
  }
  logLine(report.ok ? "\nPROVEN" : "\nNOT PROVEN");
  process.exitCode = report.ok ? 0 : 1;
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
