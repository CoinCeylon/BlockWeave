// Tops up unfunded dev wallets from wallets that have spare tADA (useful when the faucet is
// rate limited). Recipients come ONLY from the local wallet registry; there is no --to flag.
//
//   npm run cardano:fund -- --dry-run      show balances and the plan, sign nothing
//   npm run cardano:fund                   plan, ask for confirmation, submit, verify
// Flags: --amount <ada> (15)  --min <ada> (10)  --reserve <ada> (20)  --timeout <sec> (360)
//        --yes (skip the prompt, for scripted use)  --ignore-pending
import readline from "node:readline/promises";
import { MeshWallet } from "@meshsdk/core";
import type { PlannedTransfer } from "../../src/lib/cardano/funding";
import { fetchBalances, getProvider, getReader, loadAddresses, loadEnv, loadMnemonic, readPending, redact, writePending } from "./chain";
import { runFunding, policyFromArgs, type FundingDeps } from "./fundRunner";
import { buildAndSignFundingTx } from "./fundingTx";

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const has = (f: string) => argv.includes(f);
  const num = (n: string, d: number) => { const i = argv.indexOf(`--${n}`); const v = i >= 0 ? Number(argv[i + 1]) : d; if (!Number.isFinite(v) || v <= 0) throw new Error(`--${n} must be a positive number`); return v; };
  const policy = policyFromArgs(argv);
  const provider = getProvider(); // Mesh: submit only
  const reader = getReader(); // strict reads
  const addresses = loadAddresses();

  const deps: FundingDeps = {
    fetchBalances: () => fetchBalances(reader, addresses),
    txStatus: async (h) => {
      const i = await reader.txInfo(h);
      return i ? { confirmed: true, block: i.block.slice(0, 10), fee: i.fee } : { confirmed: false };
    },
    async prepare(t: PlannedTransfer) {
      const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: loadMnemonic(t.from) } });
      await wallet.init();
      const addr = await wallet.getChangeAddress();
      if (addr !== t.fromAddress) throw new Error(`the ${t.from} mnemonic does not derive the registry address; refusing to sign`);
      const utxos = await reader.addressUtxos(addr);
      const r = await buildAndSignFundingTx({ wallet, fromAddress: addr, utxos, outputs: t.outputs.map((o) => ({ address: o.address, lovelace: o.lovelace })), fetcher: provider, submitter: provider });
      return { signedTx: r.signedTx, txHash: r.txHash, fee: r.fee };
    },
    submit: (tx) => provider.submitTx(tx),
    async confirm(prompt) {
      if (has("--yes")) { console.log("--yes given: skipping the confirmation prompt."); return true; }
      if (!process.stdin.isTTY) { console.log("\nNo interactive terminal for confirmation. Run this in a terminal (or pass --yes)."); return false; }
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try { return (await rl.question(prompt)).trim().toLowerCase() === "fund"; } finally { rl.close(); }
    },
    pending: { read: readPending, write: writePending },
    log: (l) => console.log(l),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };

  process.exitCode = await runFunding(deps, { policy, dryRun: has("--dry-run"), ignorePending: has("--ignore-pending"), timeoutMs: num("timeout", 360) * 1000, pollMs: 10_000 });
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
