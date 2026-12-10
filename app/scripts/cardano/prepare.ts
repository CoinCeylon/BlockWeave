// Prepares wallets for script transactions: carves a small, separate collateral UTxO out of a
// wallet's big one (script transactions need collateral the transaction does not spend).
//
//   npm run cardano:prepare -- --role estate --dry-run
//   npm run cardano:prepare -- --role estate
//   npm run cardano:prepare -- --role all          (the four checkpoint roles use a smaller spend minimum)
// Flags: --role <estate|factory|broker|auctioneer|exporter|all> (default estate)  --dry-run  --yes  --timeout <sec> (360)
import readline from "node:readline/promises";
import { MeshWallet } from "@meshsdk/core";
import { ROLES, type RoleName } from "../../src/lib/cardano/script";
import { CHECKPOINT_PREP, ESTATE_PREP } from "../../src/lib/cardano/utxoPrep";
import { getProvider, getReader, loadAddresses, loadEnv, loadMnemonic, redact } from "./chain";
import { heldRoles, loadDeployment, requireHeld } from "./context";
import { buildAndSignFundingTx } from "./fundingTx";
import { preparePendingFile } from "./journal";
import { runPrepare, type PrepareDeps } from "./prepareRunner";

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const has = (f: string) => argv.includes(f);
  const get = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const roleArg = get("role") ?? "estate";
  if (roleArg !== "all" && !(ROLES as readonly string[]).includes(roleArg)) throw new Error(`--role must be one of ${ROLES.join(", ")} or all`);
  const timeout = Number(get("timeout") ?? 360);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("--timeout must be a positive number of seconds");

  const dep = loadDeployment();
  const addresses = loadAddresses();
  // "all" means every role a dev wallet holds (a demo deployment may register Lace accounts for the rest)
  const roles: RoleName[] = roleArg === "all" ? ROLES.filter((r) => heldRoles(dep, addresses).has(r)) : [roleArg as RoleName];
  for (const r of roles) requireHeld(dep, r, addresses); // wallet registry and deployment must agree
  const provider = getProvider(); // Mesh: fee-estimation helper only
  const reader = getReader(); // strict reads + submission

  const deps: PrepareDeps = {
    utxos: (r) => reader.addressUtxos(addresses[r]),
    txStatus: async (h) => ({ confirmed: !!(await reader.txInfo(h)) }),
    async prepareSplit(role, source, collateralLovelace) {
      const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: loadMnemonic(role) } });
      await wallet.init();
      const addr = await wallet.getChangeAddress();
      if (addr !== addresses[role]) throw new Error(`the ${role} mnemonic does not derive the registry address; refusing to sign`);
      const r = await buildAndSignFundingTx({ wallet, fromAddress: addr, utxos: [source], outputs: [{ address: addr, lovelace: collateralLovelace }], fetcher: provider });
      return { signedTx: r.signedTx, txHash: r.txHash, fee: r.fee };
    },
    submit: (tx) => reader.submitTx(tx),
    async confirm(prompt) {
      if (has("--yes")) { console.log("--yes given: skipping the confirmation prompt."); return true; }
      if (!process.stdin.isTTY) { console.log("\nNo interactive terminal for confirmation. Run this in a terminal (or pass --yes)."); return false; }
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try { return (await rl.question(prompt)).trim().toLowerCase() === "prepare"; } finally { rl.close(); }
    },
    pending: preparePendingFile(),
    log: (l) => console.log(redact(l)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };

  process.exitCode = await runPrepare(deps, {
    roles,
    policyFor: (r) => (r === "estate" ? ESTATE_PREP : CHECKPOINT_PREP),
    dryRun: has("--dry-run"),
    timeoutMs: timeout * 1000,
    pollMs: 10_000,
  });
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
