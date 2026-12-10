// Schema v2: READ-ONLY verification of a lot (or every lot) on the v2 deployment. No wallet, no key, no transaction.
// For each lot: the chain history is internally consistent, every checkpoint's public record is found in the
// store by the digest the chain recorded and matches the datum and the outputs actually spent.
//
//   npm run cardano:verify-v2                         every lot on the v2 script
//   npm run cardano:verify-v2 -- --lot <64-hex>       one lot
// Flags: --stage <Stage>  also require this stage    --checkpoints <n>  also require this many checkpoints
// Exit 0 when every lot verifies; 1 otherwise.
import { getChainLotV2, listChainLotsV2 } from "../../src/lib/cardano/v2/lotView";
import { redact } from "./chain";
import { flag, loadContextV2, logLine } from "./contextV2";
import { checkLotV2 } from "./verifyV2";

async function main() {
  const { get } = flag(process.argv.slice(2));
  const ctx = loadContextV2();
  logLine(`Deployment ${ctx.cfg.deploymentName} (schema v2)\n  script ${ctx.cfg.scriptAddress}\n  public records in ${ctx.payloadDir}\n`);
  const want = { stage: get("stage"), checkpoints: get("checkpoints") === undefined ? undefined : Number(get("checkpoints")) };

  const lotName = get("lot")?.trim().toLowerCase();
  let allOk = true;
  if (lotName) {
    const r = checkLotV2(await getChainLotV2(ctx.reader, ctx.lotCtx, ctx.store, lotName), want);
    r.lines.forEach((l) => logLine(`  ${l}`));
    allOk = r.ok;
  } else {
    const list = await listChainLotsV2(ctx.reader, ctx.lotCtx, ctx.store);
    if (list.lots.length === 0 && list.rejected.length === 0) logLine("  No lots on this deployment yet.");
    for (const lot of list.lots) {
      logLine(`Lot ${lot.lotName}`);
      const r = checkLotV2(lot, want);
      r.lines.forEach((l) => logLine(`  ${l}`));
      if (!r.ok) allOk = false;
    }
    for (const x of list.rejected) { logLine(`REJECTED  ${x.utxo}: ${x.reason}`); allOk = false; }
  }
  logLine(allOk ? "\nVERIFIED" : "\nNOT VERIFIED");
  process.exitCode = allOk ? 0 : 1;
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
