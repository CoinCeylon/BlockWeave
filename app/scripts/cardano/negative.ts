// D5: negative proofs against the REAL chain. Builds deliberately wrong checkpoint transactions for a lot
// and asks the chain's own evaluator whether the real validator accepts them. EVALUATION ONLY: this
// command has no signing and no submission code and never loads a mnemonic, so it cannot change the chain
// or burn collateral. A refusal counts as evidence only when the untampered control is accepted and the
// refusal is a genuine script failure.
//
//   npm run cardano:negative -- --lot <64-hex>                      every case that applies to the lot's current stage
//   npm run cardano:negative -- --lot <64-hex> --second-lot <64-hex> also the two-script-inputs case (second lot must be in the same stage)
// Flags: --no-write (do not save the evidence file)  --verbose (also print the evaluator's refusal text for passing cases)
// Run it once per stage (after the mint, after each checkpoint) to cover every step of the journey; on an
// Exported lot it proves the terminal rule. Evidence is written to docs/evidence/ (public data only).
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { lotTrackerCode, ROLES, type Blueprint, type RoleName } from "../../src/lib/cardano/script";
import { deriveScript } from "../../src/lib/cardano/script";
import { isPureAda } from "../../src/lib/cardano/mintTx";
import { runNegativeProofs, type Actor, type CaseResult } from "../../src/lib/cardano/tamperTx";
import { assessPrep, CHECKPOINT_PREP, ESTATE_PREP } from "../../src/lib/cardano/utxoPrep";
import { getProvider, getReader, loadAddresses, loadEnv, redact } from "./chain";
import { heldRoles, loadDeployment } from "./context";
import { readLotState } from "./lotState";
import { blueprintPath, repoRoot } from "./paths";

const ref = (u: { input: { txHash: string; outputIndex: number } }) => `${u.input.txHash}#${u.input.outputIndex}`;

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const has = (f: string) => argv.includes(f);
  const get = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const lotName = get("lot")?.trim().toLowerCase();
  if (!lotName || !/^[0-9a-f]{64}$/.test(lotName)) throw new Error("pass --lot <64-hex lot name>");
  const secondName = get("second-lot")?.trim().toLowerCase();

  const dep = loadDeployment();
  const addresses = loadAddresses();
  const held = heldRoles(dep, addresses); // a demo deployment may register Lace accounts for some roles
  const provider = getProvider(); // Mesh: script evaluation only
  const reader = getReader(); // strict reads
  const ctx = { policyId: dep.script.policyId, scriptAddress: dep.script.scriptAddress };

  const lot = await readLotState(reader, ctx, lotName);
  const second = secondName ? await readLotState(reader, ctx, secondName) : undefined;
  console.log(`\nLot ${lotName}\n  current stage ${lot.datum.stage}   utxo ${ref(lot.utxo)}`);
  if (second) console.log(`  second lot ${secondName} at ${second.datum.stage}`);

  // each wallet that is shaped for script transactions can act as a (wrong or right) signer
  const actors: Partial<Record<RoleName, Actor>> = {};
  for (const role of ROLES) {
    if (!held.has(role)) { console.log(`  ${role}: not a dev wallet in this deployment; cases that need it will be skipped`); continue; }
    const utxos = await reader.addressUtxos(addresses[role]);
    const prep = assessPrep(utxos, role === "estate" ? ESTATE_PREP : CHECKPOINT_PREP);
    if (prep.status !== "ready") { console.log(`  ${role}: wallet not prepared (${prep.status}); cases that need it will be skipped`); continue; }
    actors[role] = {
      address: addresses[role], pkh: dep.registry[role][0], collateral: prep.collateral,
      spendable: utxos.filter((u) => isPureAda(u) && ref(u) !== ref(prep.collateral)),
    };
  }

  const bp: Blueprint = JSON.parse(fs.readFileSync(blueprintPath(), "utf8"));
  const altKey = createHash("sha256").update("teatrail-negative-proof-other-script").digest("hex").slice(0, 56);
  const other = deriveScript(lotTrackerCode(bp), { ...dep.registry, exporter: [altKey] });
  const { params, costModels } = await reader.protocolParams(); // strict: never falls back to default cost models

  console.log("\nEvaluating (nothing is signed or submitted)\n");
  const line = (r: CaseResult) => console.log(`  ${r.verdict.padEnd(12)} ${r.group.padEnd(13)} ${r.label}${r.verdict === "PASS" && !has("--verbose") ? "" : `\n               -> ${r.outcome.kind}${"detail" in r.outcome ? `: ${r.outcome.detail}` : ""}`}`);
  const report = await runNegativeProofs(
    {
      appliedCode: dep.script.appliedCode, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, otherScriptAddress: other.scriptAddress,
      lot: lot.utxo, datum: lot.datum, actors, secondLot: second ? { utxo: second.utxo, datum: second.datum } : undefined,
      evaluator: provider, costModels, protocol: params,
    },
    { pauseMs: 350, onResult: line },
  );
  for (const s of report.skipped) console.log(`  SKIPPED      ${s.id}: ${s.why}`);

  const tampered = report.results.filter((r) => r.group !== "control");
  console.log(`\n${report.nextStage ? `Control (the valid ${report.stage} -> ${report.nextStage} checkpoint): ${report.controlOk ? "ACCEPTED by the real validator" : "NOT ACCEPTED, so the refusals below prove nothing"}` : `${report.stage} is terminal: there is no valid next step, so there is no control`}`);
  console.log(`Tampered checkpoints refused by the validator: ${tampered.filter((r) => r.verdict === "PASS").length} of ${tampered.length}`);

  if (!has("--no-write")) {
    const dir = path.join(repoRoot(), "docs", "evidence");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `d5-negative-${report.stage.toLowerCase()}-${lotName.slice(0, 12)}.json`);
    fs.writeFileSync(file, JSON.stringify({
      generatedAt: new Date().toISOString(), network: "preprod", note: "evaluation only: nothing signed, nothing submitted, no collateral at risk",
      policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, lotName, lotUtxo: ref(lot.utxo), stage: report.stage, nextStage: report.nextStage,
      controlAccepted: report.nextStage ? report.controlOk : null, allRefusedByValidator: report.allRefused,
      skipped: report.skipped, results: report.results.map((r) => ({ id: r.id, group: r.group, label: r.label, expect: r.expect, verdict: r.verdict, outcome: r.outcome.kind, detail: "detail" in r.outcome ? r.outcome.detail : undefined })),
    }, null, 2) + "\n");
    console.log(`Evidence saved: ${path.relative(repoRoot(), file)}`);
  }
  console.log(report.ok ? "\nPROVEN" : "\nNOT PROVEN");
  process.exitCode = report.ok ? 0 : 1;
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
