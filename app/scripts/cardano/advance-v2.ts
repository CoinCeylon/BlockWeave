// Schema v2 on Preprod: records ONE checkpoint on a lot, signed by the right role's wallet (Processed: factory,
// Brokered: broker, Sold: auctioneer as a labelled demo-manual sale, Exported: exporter). The data is the demo
// data that always satisfies the contract rules (v2/demoData.ts). The public record is stored before signing.
//
//   npm run cardano:advance-v2 -- --lot <64-hex> --dry-run        build + evaluate; store, sign, submit NOTHING
//   npm run cardano:advance-v2 -- --lot <64-hex>                  the real step: shows the plan, you type "go"
//   npm run cardano:advance-v2 -- --recover [--resubmit]          finish or inspect an earlier attempt
// --lot defaults to the lot of the latest entry in the v2 journal. Flag: --timeout <sec> (360)
import { redact } from "./chain";
import { flag, loadContextV2, logLine, stepJournalFile } from "./contextV2";
import { runStep } from "./stepRunnerV2";
import { advanceDeps } from "./stepWiringV2";

async function main() {
  const argv = process.argv.slice(2);
  const { has, get } = flag(argv);
  const timeout = Number(get("timeout") ?? 360);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("--timeout must be a positive number of seconds");
  const recover = has("--recover");

  let lotName = get("lot")?.trim().toLowerCase();
  if (lotName !== undefined && !/^[0-9a-f]{64}$/.test(lotName)) throw new Error("--lot must be the 64-hex lot name");
  if (lotName === undefined) {
    const entries = stepJournalFile().read().entries;
    lotName = entries[entries.length - 1]?.lotName;
    if (!lotName && !recover) throw new Error("pass --lot <64-hex lot name> (the v2 journal has no lot yet)");
    if (lotName) logLine(`Using the lot of the latest journal entry: ${lotName}`);
  }

  const ctx = loadContextV2();
  logLine(`Deployment ${ctx.cfg.deploymentName} (schema v2)  policy ${ctx.cfg.policyId}\n  public records in ${ctx.payloadDir}`);
  process.exitCode = await runStep(advanceDeps(ctx, { lotName: lotName ?? "0".repeat(64) }), {
    dryRun: has("--dry-run"), recover, resubmit: has("--resubmit"), timeoutMs: timeout * 1000, pollMs: 10_000,
  });
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
