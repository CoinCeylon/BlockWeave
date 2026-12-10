// Schema v2 on Preprod: mints ONE lot passport (the estate wallet signs), with the public record stored first.
//
//   npm run cardano:mint-v2 -- --dry-run                  build + evaluate against the real chain; store, sign, submit NOTHING
//   npm run cardano:mint-v2                               the real mint: shows the plan, you type "go" to store, sign and submit
//   npm run cardano:mint-v2 -- --recover [--resubmit]     finish or inspect an earlier attempt
// Flags: --lot-id <text> (default TT-V2-<today>-<time>)  --harvest-date YYYY-MM-DD (default 10 days ago)
//        --green-leaf-kg <n>  --timeout <sec> (360)
// Run from the worktree with TEATRAIL_SECRETS_ROOT pointing at the folder that holds .secrets/ and .env.local.
import { defaultHarvestDate } from "../../src/lib/cardano/v2/demoData";
import { redact } from "./chain";
import { flag, loadContextV2, logLine } from "./contextV2";
import { runStep } from "./stepRunnerV2";
import { mintDeps } from "./stepWiringV2";

async function main() {
  const argv = process.argv.slice(2);
  const { has, get } = flag(argv);
  const timeout = Number(get("timeout") ?? 360);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("--timeout must be a positive number of seconds");
  const harvestDate = get("harvest-date") ?? defaultHarvestDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(harvestDate)) throw new Error("--harvest-date must look like 2026-11-24");
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
  const lotId = get("lot-id") ?? `TT-V2-${stamp}`;
  const kgArg = get("green-leaf-kg");
  const greenLeafKg = kgArg === undefined ? undefined : Number(kgArg);
  if (greenLeafKg !== undefined && !(greenLeafKg > 0)) throw new Error("--green-leaf-kg must be a positive number");

  const ctx = loadContextV2();
  logLine(`Deployment ${ctx.cfg.deploymentName} (schema v2)  policy ${ctx.cfg.policyId}\n  script ${ctx.cfg.scriptAddress}\n  public records in ${ctx.payloadDir}`);
  process.exitCode = await runStep(mintDeps(ctx, { lotId, harvestDate, greenLeafKg }), {
    dryRun: has("--dry-run"), recover: has("--recover"), resubmit: has("--resubmit"), timeoutMs: timeout * 1000, pollMs: 10_000,
  });
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
