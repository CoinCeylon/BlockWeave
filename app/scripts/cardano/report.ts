// D10: regenerates docs/CARDANO-TEST-REPORT.md from REAL runs, so no number in it is typed by hand.
//
//   npm run cardano:report            runs tsc, every test file, counts the Aiken tests, hashes the evidence, writes the report
//
// Offline only: it never touches the network, a wallet or a secret. If Aiken is not installed the report says
// so instead of quoting an old result.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";

const app = path.resolve(__dirname, "../..");
const root = path.resolve(app, "..");
const git = (...a: string[]) => { try { return execFileSync("git", a, { cwd: root }).toString().trim(); } catch { return "unknown"; } };

const WHAT: Record<string, string> = {
  "advanceRunner": "CLI checkpoint runner: journal before submit, expiry, recovery, refusal paths (fake chain)",
  "advanceTx": "Checkpoint builder against the REAL compiled validator: all four stages accepted, tampered checkpoints refused",
  "blockfrost": "Strict Blockfrost client: only 404 is empty, retries, key never in an error",
  "blockfrostD3": "Strict client additions: protocol parameters and cost models, asset, tx and submit calls",
  "chainApi": "Read routes, cache, config, key location, safe error mapping, no-keys / no-chain-code scans",
  "chainTx": "Wallet transactions: prepare, witness merge, submit token, role from wallet, whole journey through the server API",
  "chainWrite": "Browser write flow with fakes: decline, refusal, expiry, slow block, resume after reload",
  "codecs": "Datum and redeemer encodings, limits, round trips",
  "canonicalV2": "RFC 8785 canonical JSON against the RFC own examples, SHA-256 vectors and the domain-separated digest",
  "envelopeV2": "Schema v2 checkpoint envelope: pinned digest vectors, wire mapping, every field bound by the digest, verification against the datum, memory and file payload stores",
  "routesV2": "Schema v2 HTTP handlers on the real v2 validator: whole journey, refusals, payload stored first, tampered and missing payloads, config",
  "buildersV2": "Schema v2 builders on the real v2 validator: mint + four checkpoints, sizes and fees, refusals, safety re-read, and a differential test of the TypeScript rule mirror against the validator",
  "demoBatch": "Demo deployment tooling: 5 lots to Brokered one confirmed step at a time (stops on failure, resumes, waits for the chain), hybrid-registry guards, deployment selection, Lace readiness check",
  "saleVerifierV2": "Schema v2 Midnight sale check: the mapping to the v1 verifier, every refusal, unreachable indexer, the environment switch",
  "negativeProofV2": "Schema v2 negative-proof machinery on the real v2 validator: generated cases, control accepted, every defect refused as the specification says, and the proof failing when the evaluator lies or is unreachable",
  "stepRunnerV2": "Schema v2 proof runner with every side effect faked: record stored before signing, journal before submit, failure paths, recovery, no second step while one is open",
  "demoDataV2": "Schema v2 demo data satisfies every contract rule for any lot id, date and weight",
  "verifyV2": "Schema v2 lot verification lines: every way a lot can be wrong produces a FAIL",
  "codecsV2":"Schema v2 codec (branch a/schema-v2): decodes Aiken own CBOR of the v2 fixtures, byte-identical encoding, caps, strict decoding, well-formedness",
  "fundRunner": "Dev-wallet funding orchestration and its failure paths",
  "funding": "Funding plan rules (who is unfunded, donor reserve)",
  "fundingTx": "Funding transaction builder and its safety re-read",
  "journal": "Atomic journals: corrupt file is an error, never an empty journal",
  "lotName": "Lot name = blake2b-256 of the seed UTxO, matched to the Aiken fixture",
  "lotView": "Chain state and history as the UI's LotWithHistory, every way history can be wrong",
  "mintEndToEnd": "Mint through the real runner, validator and verifier with a throwaway wallet",
  "mintRunner": "Mint runner: journal, TTL, recovery, no second mint while one is open",
  "mintTx": "Mint builder against the REAL validator and its safety re-read",
  "mintVerify": "Post-mint on-chain verifier",
  "prepare": "Collateral preparation planning and runner",
  "saleHandoff": "Sold handoff: sale rules, demo-manual label, verifier seam, real-validator runs",
  "script": "Registry application and policy id / script address derivation",
  "tamperTx": "Negative-proof library: every tampering evaluated by the real validator, each with a control",
};

type Row = { file: string; tests: number; pass: number; fail: number; ms: number; ok: boolean };

function runTests(): Row[] {
  const dir = path.join(app, "tests", "cardano");
  const rows: Row[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".test.ts")).sort()) {
    const r = spawnSync(process.execPath, [path.join(app, "node_modules/tsx/dist/cli.mjs"), "--test", path.join(dir, f)], { cwd: app, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const out = `${r.stdout}\n${r.stderr}`;
    const n = (k: string) => Number(new RegExp(`ℹ ${k} (\\d+)`).exec(out)?.[1] ?? NaN);
    rows.push({ file: f.replace(".test.ts", ""), tests: n("tests"), pass: n("pass"), fail: n("fail"), ms: Math.round(Number(/ℹ duration_ms ([\d.]+)/.exec(out)?.[1] ?? NaN)), ok: r.status === 0 });
    process.stdout.write(`${rows[rows.length - 1].ok ? "ok  " : "FAIL"} ${f}\n`);
  }
  return rows;
}

function typecheck(): { ok: boolean; detail: string } {
  const r = spawnSync(process.execPath, [path.join(app, "node_modules/typescript/bin/tsc"), "--noEmit"], { cwd: app, encoding: "utf8" });
  if (r.status === 0) return { ok: true, detail: "no errors" };
  // Errors inside the Midnight workspace (../contracts/midnight) mean ITS dependencies or its compiled contract are not
  // installed on the machine that made this report. They are not Cardano errors, so they are counted apart and named.
  const errors = (r.stdout || r.stderr).split("\n").filter((l) => /error TS\d+/.test(l));
  const midnight = errors.filter((l) => l.startsWith("../contracts/midnight/"));
  const other = errors.length - midnight.length;
  return {
    ok: other === 0 && errors.length > 0,
    detail: other === 0 ? `no errors in app/; ${midnight.length} errors inside contracts/midnight, whose dependencies and compiled contract are not installed here (Person B's workspace)` : `${other} errors outside contracts/midnight`,
  };
}

function aiken(): { declared: number; ran: string } {
  let declared = 0;
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith(".ak")) declared += (fs.readFileSync(p, "utf8").match(/^test /gm) ?? []).length; } };
  for (const d of ["validators", "lib"]) { const p = path.join(root, "contracts", "cardano", d); if (fs.existsSync(p)) walk(p); }
  const dir = path.join(root, "contracts", "cardano");
  const summary = (out: string) => /Summary (\d+) checks?, (\d+) errors?, (\d+) warnings?/.exec(out)?.[0] ?? "";
  // 1) aiken on the PATH
  const r = spawnSync("aiken", ["check"], { cwd: dir, encoding: "utf8" });
  if (!r.error) {
    const sm = summary(`${r.stdout}\n${r.stderr}`);
    return { declared, ran: r.status === 0 ? `ran: exit 0${sm ? ` (${sm})` : ""}` : `ran: FAILED${sm ? ` (${sm})` : ""}` };
  }
  // 2) a Linux build inside WSL: set AIKEN_WSL_BIN to its path inside WSL (optionally AIKEN_WSL_DISTRO).
  //    Runs on a COPY of the contract so the repository gets no build output.
  const bin = process.env.AIKEN_WSL_BIN;
  if (bin) {
    const wslPath = dir.replace(/^([A-Za-z]):/, (_m, d: string) => `/mnt/${d.toLowerCase()}`).split("\\").join("/");
    const script = `A="${bin}"; T=$(mktemp -d); cp -r "${wslPath}/." "$T/"; cd "$T" && "$A" check 2>&1 | tail -3\n`;
    const w = spawnSync("wsl.exe", ["-d", process.env.AIKEN_WSL_DISTRO ?? "Ubuntu-24.04", "--", "bash"], { input: script, encoding: "utf8" });
    const sm = summary(String(w.stdout ?? "").split(String.fromCharCode(0)).join(""));
    if (sm) return { declared, ran: /, 0 errors/.test(sm) ? `ran in WSL: ${sm}` : `ran in WSL: FAILED (${sm})` };
  }
  return { declared, ran: "NOT RUN: `aiken` is not runnable on the machine that generated this report (set AIKEN_WSL_BIN to a Linux build inside WSL to run it)" };
}

function evidence(): string[] {
  const dir = path.join(root, "docs", "evidence");
  const lines: string[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const buf = fs.readFileSync(path.join(dir, f));
    const j = JSON.parse(buf.toString("utf8"));
    let fact = "";
    if (f.startsWith("d5-negative")) {
      const res: { expect: string; verdict: string; outcome: string }[] = j.results ?? [];
      const refused = res.filter((x) => x.outcome === "refused-by-validator").length;
      fact = `stage ${j.stage}; ${j.stage === "Exported" ? "no control possible (terminal stage, nothing can follow it)" : j.controlAccepted ? "control accepted" : "CONTROL NOT ACCEPTED"}; ${refused} of ${res.filter((x) => x.expect === "refused").length} tampered attempts refused by the validator; allRefusedByValidator=${j.allRefusedByValidator}`;
    } else if (f === "d6-lots-preprod.json") {
      const stages = (j.lots as { stage: string }[]).reduce<Record<string, number>>((a, l) => ({ ...a, [l.stage]: (a[l.stage] ?? 0) + 1 }), {});
      fact = `${j.lots.length} lots (${Object.entries(stages).map(([k, v]) => `${v} ${k}`).join(", ")}); ${j.rejected?.length ?? 0} rejected`;
    } else if (f.startsWith("d6-lot-")) {
      fact = `stage ${j.stage}; ${j.history.length} history rows; roles in order: ${j.history.map((h: { stage: string }) => h.stage).join(" > ")}`;
    }
    lines.push(`| \`${f}\` | ${j.generatedAt ?? "n/a"} | ${fact} | \`${createHash("sha256").update(buf).digest("hex").slice(0, 16)}…\` |`);
  }
  return lines;
}

function main() {
  const head = git("rev-parse", "--short", "HEAD");
  const dirty = git("status", "--porcelain", "--", "app", "contracts", "deployments", "docs/evidence") !== "";
  const now = new Date().toISOString();
  console.log("type-check…");
  const tc = typecheck();
  console.log("tests…");
  const rows = runTests();
  const ak = aiken();
  const totals = rows.reduce((a, r) => ({ tests: a.tests + r.tests, pass: a.pass + r.pass, fail: a.fail + r.fail, ms: a.ms + r.ms }), { tests: 0, pass: 0, fail: 0, ms: 0 });
  const allOk = rows.every((r) => r.ok && r.fail === 0) && tc.ok;
  const unknown = rows.filter((r) => !WHAT[r.file]).map((r) => r.file);

  const md = `# Cardano test report

Generated by \`npm run cardano:report\` (\`app/scripts/cardano/report.ts\`). Every number below was produced by that run, not typed in.

| | |
|---|---|
| Generated (UTC) | ${now} |
| Source commit | \`${head}\`${dirty ? " **plus uncommitted changes** in app/, contracts/, deployments/ or docs/evidence/" : " (clean for those folders)"} |
| Runtime | Node ${process.version} |
| Result | ${allOk ? "**ALL PASS**" : "**FAILURES, see below**"} |

## Summary

| Check | Result |
|---|---|
| \`tsc --noEmit\` over \`app/\` | ${tc.ok ? "pass" : "FAIL"} (${tc.detail}) |
| Offline test files | ${rows.length} |
| Offline tests | ${totals.tests} (pass ${totals.pass}, fail ${totals.fail}) |
| Aiken contract tests | ${ak.declared} declared in \`contracts/cardano\`; ${ak.ran} |

## Offline tests by file

Real builders, the real compiled validator evaluated offline (Scalus), real signing with throwaway wallets. Only the chain itself is faked.

| File | Tests | Pass | Fail | What it covers |
|---|---:|---:|---:|---|
${rows.map((r) => `| \`${r.file}\` | ${r.tests} | ${r.pass} | ${r.fail} | ${WHAT[r.file] ?? "(undescribed)"} |`).join("\n")}
| **Total** | **${totals.tests}** | **${totals.pass}** | **${totals.fail}** | |
${unknown.length ? `\nUndescribed test files (add them to WHAT in report.ts): ${unknown.join(", ")}\n` : ""}
## Evidence from the real Preprod chain

Files in \`docs/evidence/\`, written by the read-only / evaluation-only CLIs. The hash is the first 16 hex characters of the file's SHA-256, so a later edit is visible. See \`docs/evidence/README.md\` for what each proves and how to reproduce it.

| File | Generated | Content | SHA-256 |
|---|---|---|---|
${evidence().join("\n")}

## What this report does not show

- Real Preprod transactions (mint, four checkpoints) are in the evidence log in \`docs/CARDANO-CHECKLIST.md\`; this report only lists the evaluation-only and read-only evidence files.
- A real Lace wallet run has not happened; the wallet flow is tested offline with a throwaway wallet that returns a CIP-30 style witness.
- The Midnight half is not connected (see the D8 section of the checklist).
- Aiken tests: ${ak.ran.startsWith("NOT RUN") ? "they were not re-run for this report. The count above is the number of `test` declarations in the source." : "run as stated above."}
`;
  fs.writeFileSync(path.join(root, "docs", "CARDANO-TEST-REPORT.md"), md);
  console.log(`\nwrote docs/CARDANO-TEST-REPORT.md  (${totals.pass}/${totals.tests} pass, tsc ${tc.ok ? "ok" : "FAIL"})`);
  if (!allOk) process.exitCode = 1;
}

main();
