// D3: mints ONE lot passport NFT with the estate wallet and locks it at the LotTracker script.
//
//   npm run cardano:mint -- --dry-run                       build + evaluate against the real chain, sign nothing
//   npm run cardano:mint -- --region "Nuwara Eliya" --grade BOPF --weight 1200 --note "First flush"
//   npm run cardano:mint -- --recover                       finish / inspect an earlier attempt (never mints a new lot)
//   npm run cardano:mint -- --recover --resubmit            also re-send the stored signed tx (identical bytes)
// Flags: --region --grade --weight <kg> --harvest-date <YYYY-MM-DD> (default today, UTC) --note
//        --dry-run  --yes  --timeout <sec> (360)
import readline from "node:readline/promises";
import { MeshWallet, resolveTxHash } from "@meshsdk/core";
import { buildMintTx } from "../../src/lib/cardano/mintTx";
import { getProvider, getReader, loadAddresses, loadEnv, loadMnemonic, redact } from "./chain";
import { assertRoleAddress, loadDeployment } from "./context";
import { mintJournalFile } from "./journal";
import { runMint, type MintDeps } from "./mintRunner";
import { verifyLot } from "./mintVerify";

function parseHarvestDate(v: string | undefined): number {
  if (!v) { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("--harvest-date must look like 2026-11-20");
  const t = Date.parse(`${v}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new Error("--harvest-date is not a real date");
  return t;
}

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const has = (f: string) => argv.includes(f);
  const get = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const weight = Number(get("weight") ?? 1200);
  const timeout = Number(get("timeout") ?? 360);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("--timeout must be a positive number of seconds");
  const lot = {
    region: get("region") ?? "Nuwara Eliya",
    grade: get("grade") ?? "BOPF",
    weightKg: weight,
    harvestDate: parseHarvestDate(get("harvest-date")),
    note: get("note") ?? "",
  };

  const dep = loadDeployment();
  const estateAddress = loadAddresses().estate;
  const estatePkh = assertRoleAddress(dep, "estate", estateAddress);
  const provider = getProvider(); // Mesh: script evaluation only
  const reader = getReader(); // strict reads + submission
  const ctx = { policyId: dep.script.policyId, scriptAddress: dep.script.scriptAddress, estatePkh };

  const deps: MintDeps = {
    estateAddress,
    policyId: ctx.policyId,
    scriptAddress: ctx.scriptAddress,
    utxos: () => reader.addressUtxos(estateAddress),
    tip: () => reader.tip(),
    txDetail: (h) => reader.txDetail(h),
    async build({ seed, collateral, spendable }) {
      const { params, costModels } = await reader.protocolParams(); // strict: never falls back to default cost models
      return buildMintTx({
        ...dep.script, estateAddress, estatePkh, seed, collateral, spendable, lot,
        evaluator: provider, costModels, protocol: params, coinsPerUtxoByte: BigInt(params.coinsPerUtxoSize ?? 4310),
      });
    },
    async sign(unsignedTx, expectedTxHash) {
      const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: loadMnemonic("estate") } });
      await wallet.init();
      if ((await wallet.getChangeAddress()) !== estateAddress) throw new Error("the estate mnemonic does not derive the registry address; refusing to sign");
      const signed = await wallet.signTx(unsignedTx);
      if (resolveTxHash(signed) !== expectedTxHash) throw new Error("signing changed the transaction id; refusing to continue");
      return signed;
    },
    submit: (tx) => reader.submitTx(tx),
    verify: (e) => verifyLot(reader, ctx, e.lotName, { txHash: e.txHash, datum: e.datum, seed: e.seed }),
    journal: mintJournalFile(),
    async confirm(prompt) {
      if (has("--yes")) { console.log("--yes given: skipping the confirmation prompt."); return true; }
      if (!process.stdin.isTTY) { console.log("\nNo interactive terminal for confirmation. Run this in a terminal (or pass --yes)."); return false; }
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try { return (await rl.question(prompt)).trim().toLowerCase() === "mint"; } finally { rl.close(); }
    },
    log: (l) => console.log(redact(l)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => new Date().toISOString(),
  };

  process.exitCode = await runMint(deps, { lot, dryRun: has("--dry-run"), recover: has("--recover"), resubmit: has("--resubmit"), timeoutMs: timeout * 1000, pollMs: 10_000 });
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
