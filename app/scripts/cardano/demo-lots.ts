// Takes a DEMO deployment to N lots at Brokered (default 5), for the video, the rehearsals, the finale and a spare.
// Each lot is minted by the estate dev wallet and moved by the factory and broker dev wallets; the auctioneer and
// exporter stay untouched (on stage they are Lace accounts). It runs the existing mint and advance CLIs, one
// transaction at a time, so every step keeps their journal, expiry and on-chain verification.
//
//   $env:TEATRAIL_DEPLOYMENT = "preprod-demo"
//   npm run cardano:demo-lots -- --dry-run        read the chain, show the plan, do nothing
//   npm run cardano:demo-lots                     show the plan, you type "go" once, then it runs every step
// Flags: --count <n> (5, at most 10)  --dry-run  --allow-dev (also allow preprod-dev)  --timeout <sec> (360, per step)
// Safe to stop and re-run at any point: it reads the chain first and never repeats a step.
import path from "node:path";
import readline from "node:readline/promises";
import { spawn } from "node:child_process";
import { ROLES } from "../../src/lib/cardano/script";
import { listChainLots, type LotViewContext } from "../../src/lib/cardano/lotView";
import { assessPrep, CHECKPOINT_PREP, ESTATE_PREP } from "../../src/lib/cardano/utxoPrep";
import { getReader, loadAddresses, loadEnv, redact } from "./chain";
import { heldRoles, loadDeployment } from "./context";
import { remainingSteps, runBatch, type BatchDeps } from "./demoBatch";

const app = process.cwd();
const tsx = path.join(app, "node_modules", "tsx", "dist", "cli.mjs");
const script = (f: string) => path.join(app, "scripts", "cardano", f);

function child(file: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [tsx, script(file), ...args], { stdio: "inherit", env: process.env, cwd: app });
    p.on("error", () => resolve(1));
    p.on("close", (code) => resolve(code ?? 1));
  });
}

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const has = (f: string) => argv.includes(f);
  const get = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const target = Number(get("count") ?? 5);
  if (!Number.isInteger(target) || target < 1 || target > 10) throw new Error("--count must be a whole number from 1 to 10");
  const timeout = Number(get("timeout") ?? 360);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("--timeout must be a positive number of seconds");

  if (!process.env.TEATRAIL_DEPLOYMENT?.trim()) throw new Error("set TEATRAIL_DEPLOYMENT first (for example $env:TEATRAIL_DEPLOYMENT = \"preprod-demo\"): this command never guesses a deployment");
  const dep = loadDeployment();
  if (dep.name === "preprod-dev" && !has("--allow-dev")) throw new Error("preprod-dev holds the real dev lots; this command is for a demo deployment. Pass --allow-dev only if you really mean it.");

  const addresses = loadAddresses();
  const held = heldRoles(dep, addresses);
  for (const r of ["estate", "factory", "broker"] as const)
    if (!held.has(r)) throw new Error(`in deployment "${dep.name}" the ${r} is not a dev wallet, so this command cannot sign for it. It needs the estate, factory and broker dev wallets.`);

  const reader = getReader();
  const ctx: LotViewContext = {
    policyId: dep.script.policyId, scriptAddress: dep.script.scriptAddress,
    roleKeys: Object.fromEntries(ROLES.map((r) => [r, dep.registry[r][0]])) as LotViewContext["roleKeys"],
  };

  // the three signing wallets must already be shaped for script transactions (collateral + a fee UTxO)
  const notReady: string[] = [];
  for (const r of ["estate", "factory", "broker"] as const) {
    const prep = assessPrep(await reader.addressUtxos(addresses[r]), r === "estate" ? ESTATE_PREP : CHECKPOINT_PREP);
    if (prep.status !== "ready") notReady.push(`${r}: ${prep.status === "blocked" ? prep.reason : "needs a separate 5 tADA collateral UTxO"} (run: npm run cardano:prepare -- --role ${r})`);
  }
  if (notReady.length) throw new Error(`these wallets are not ready:\n  ${notReady.join("\n  ")}`);

  const list = async () => {
    const { lots, rejected } = await listChainLots(reader, ctx);
    if (rejected.length) throw new Error(`the chain shows ${rejected.length} UTxO(s) at this script that are not valid lots (${rejected[0].reason}); refusing to continue`);
    return lots.map((l) => ({ name: l.lotName, stage: l.stage }));
  };

  const lots = await list();
  const steps = remainingSteps(lots, target);
  console.log(`\nDeployment ${dep.name}\n  policy ${dep.script.policyId}\n  script ${dep.script.scriptAddress}`);
  console.log(`  signing wallets here: estate, factory, broker (dev wallets)`);
  console.log(`  not touched: ${ROLES.filter((r) => !held.has(r)).join(", ") || "none"} (registered keys ${ROLES.filter((r) => !held.has(r)).map((r) => `${r} ${dep.registry[r][0].slice(0, 10)}…`).join(", ") || "-"})`);
  console.log(`\nLots on this deployment now: ${lots.length}`);
  for (const l of lots) console.log(`  ${l.name.slice(0, 12)}…  ${l.stage}`);
  console.log(`\nGoal: ${target} lot(s) at Brokered.  Transactions still needed: ${steps} (about 0.5 tADA fee each; each is checked on chain before the next).`);
  if (steps === 0) { console.log("\nNothing to do."); return; }
  if (has("--dry-run")) { console.log("\nDry run: nothing was signed or submitted."); return; }

  if (!process.stdin.isTTY) { console.log("\nNo interactive terminal for confirmation. Run this in a terminal."); process.exitCode = 1; return; }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let go: string;
  try { go = await rl.question(`\nType "go" to sign and submit these ${steps} transaction(s) on Preprod with the estate, factory and broker dev wallets (anything else cancels): `); } finally { rl.close(); }
  if (go.trim().toLowerCase() !== "go") { console.log("Cancelled. Nothing was signed or submitted."); process.exitCode = 1; return; }

  const deps: BatchDeps = {
    listLots: list,
    mint: (n) => child("mint.ts", ["--yes", "--region", "Nuwara Eliya", "--grade", "BOPF", "--weight", "1200", "--note", `Demo lot ${n}`, "--timeout", String(timeout)]),
    advance: (lot, role) => child("advance.ts", ["--yes", "--lot", lot, "--role", role, "--note", role === "factory" ? "CTC, processed" : "Received at broker", "--timeout", String(timeout)]),
    log: (l) => console.log(redact(l)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  const res = await runBatch(deps, { target, maxSteps: steps + 3 });
  console.log(`\n${res.code === 0 ? "DONE" : "STOPPED"}: ${res.message}`);
  console.log(`\nLots now (${res.lots.length}):`);
  for (const l of res.lots) console.log(`  ${l.name}  ${l.stage}`);
  if (res.code === 0) console.log(`\nPost the lot names above in the group (only the 64-hex names: they are public).`);
  process.exitCode = res.code;
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
