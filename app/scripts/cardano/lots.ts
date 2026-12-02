// D6: read the lot passports from Cardano Preprod the way the UI will see them. READ ONLY: no wallet, no
// mnemonic, no signing, no submission.
//
//   npm run cardano:lots                      list every lot (stage, holder, journey length, whether the history checks out)
//   npm run cardano:lots -- --lot <64-hex>    one lot as the exact JSON the UI receives (LotWithHistory + chain)
//   npm run cardano:lots -- --json            the whole list as JSON
//   add --write to save the output under docs/evidence/ (public data only)
import fs from "node:fs";
import path from "node:path";
import { ROLES } from "../../src/lib/cardano/script";
import { getChainLot, listChainLots, type ChainLot, type LotViewContext } from "../../src/lib/cardano/lotView";
import { getReader, loadEnv, redact } from "./chain";
import { loadDeployment } from "./context";
import { repoRoot } from "./paths";

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-4)}`;

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const has = (f: string) => argv.includes(f);
  const get = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const lotName = get("lot")?.trim().toLowerCase();

  const dep = loadDeployment();
  const ctx: LotViewContext = {
    policyId: dep.script.policyId,
    scriptAddress: dep.script.scriptAddress,
    roleKeys: Object.fromEntries(ROLES.map((r) => [r, dep.registry[r][0]])) as LotViewContext["roleKeys"],
  };
  const reader = getReader();
  const save = (name: string, data: unknown) => {
    if (!has("--write")) return;
    const dir = path.join(repoRoot(), "docs", "evidence");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
    console.error(`Saved ${path.relative(repoRoot(), file)}`);
  };

  if (lotName) {
    const lot = await getChainLot(reader, ctx, lotName);
    if (!lot) { console.error(`No lot ${lotName} on this deployment (policy ${ctx.policyId}).`); process.exitCode = 1; return; }
    console.log(JSON.stringify(lot, null, 2));
    save(`d6-lot-${lotName.slice(0, 12)}.json`, lot);
    process.exitCode = lot.chain.historyOk ? 0 : 1;
    return;
  }

  const { lots, rejected } = await listChainLots(reader, ctx);
  if (has("--json")) {
    console.log(JSON.stringify({ lots, rejected }, null, 2));
  } else {
    console.log(`\nLots on preprod (policy ${short(ctx.policyId)}, script ${short(ctx.scriptAddress)}): ${lots.length}\n`);
    const row = (l: ChainLot) => `  ${short(l.lotName)}  ${l.stage.padEnd(9)} ${String(l.history.length).padStart(2)} step(s)  ${l.region} / ${l.grade} / ${l.weightKg} kg  holder ${l.history[l.history.length - 1]?.byName ?? "?"}  ${l.chain.historyOk ? "history OK" : `HISTORY PROBLEM: ${l.chain.problems.join("; ")}`}`;
    for (const l of lots) console.log(row(l));
    if (rejected.length) {
      console.log(`\nRejected UTxOs (not shown as lots): ${rejected.length}`);
      for (const r of rejected) console.log(`  ${r.utxo}: ${r.reason}`);
    }
    console.log();
  }
  save("d6-lots-preprod.json", { generatedAt: new Date().toISOString(), network: "preprod", policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, lots, rejected });
  process.exitCode = lots.every((l) => l.chain.historyOk) && rejected.length === 0 ? 0 : 1;
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
