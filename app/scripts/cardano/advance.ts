// D4: records ONE checkpoint on an existing lot passport, signed by the role wallet for the next stage.
//
//   npm run cardano:advance -- --lot <64-hex> --role factory --dry-run     build + evaluate on the real chain, sign nothing
//   npm run cardano:advance -- --lot <64-hex> --role factory --note "CTC, 1180 kg"
//   npm run cardano:advance -- --lot <64-hex> --role broker --note "Lot 42"
//   npm run cardano:advance -- --lot <64-hex> --role auctioneer --winner buyer-7 --price 1450 --auction-id a1
//   npm run cardano:advance -- --lot <64-hex> --role exporter --note "HAM, container 7"
//   npm run cardano:advance -- --recover [--lot <64-hex>] [--resubmit]     finish / inspect an earlier attempt
// Flags: --lot --role --note --winner --price --auction-id (Sold only; typed by hand, so the auction id is stored on chain
//        as "demo-manual:<id>" until the Midnight handoff exists)  --dry-run  --yes  --timeout <sec> (360)  --recover  --resubmit
import readline from "node:readline/promises";
import { MeshWallet, resolveTxHash } from "@meshsdk/core";
import { buildAdvanceTx, CHECKPOINT_ROLES, type AdvanceInput, type CheckpointRole } from "../../src/lib/cardano/advanceTx";
import { ROLES } from "../../src/lib/cardano/script";
import { manualSale } from "../../src/lib/cardano/saleHandoff";
import { getProvider, getReader, loadAddresses, loadEnv, loadMnemonic, redact } from "./chain";
import { loadDeployment, requireHeld } from "./context";
import { verifyAdvance } from "./advanceVerify";
import { advanceJournalFile } from "./journal";
import { runAdvance, type AdvanceDeps } from "./advanceRunner";
import { readLotState } from "./lotState";

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const has = (f: string) => argv.includes(f);
  const get = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const timeout = Number(get("timeout") ?? 360);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("--timeout must be a positive number of seconds");

  const roleArg = get("role");
  if (roleArg !== undefined && !(CHECKPOINT_ROLES as readonly string[]).includes(roleArg)) throw new Error(`--role must be one of ${CHECKPOINT_ROLES.join(", ")}`);
  const lotArg = get("lot")?.trim().toLowerCase();
  if (lotArg !== undefined && !/^[0-9a-f]{64}$/.test(lotArg)) throw new Error("--lot must be the 64-hex lot name");

  const winner = get("winner");
  const auctionId = get("auction-id");
  const priceArg = get("price");
  const anySale = winner !== undefined || auctionId !== undefined || priceArg !== undefined;
  let advance: AdvanceInput = { note: get("note") ?? "" };
  if (anySale) {
    if (winner === undefined || auctionId === undefined || priceArg === undefined) throw new Error("a sale needs all of --winner, --price and --auction-id");
    if (!/^\d+$/.test(priceArg)) throw new Error("--price must be a whole number of LKR");
    advance = { ...advance, sale: manualSale({ winner, priceLkr: Number(priceArg), auctionId }) }; // labelled "demo-manual:" on chain
  }

  const dep = loadDeployment();
  const addresses = loadAddresses();
  // a demo deployment may register Lace accounts for some roles: the registry is the truth for keys; only roles a dev wallet holds can be acted for
  const roleKeys = Object.fromEntries(ROLES.map((r) => [r, dep.registry[r][0]])) as Record<(typeof ROLES)[number], string>;
  const provider = getProvider(); // Mesh: script evaluation only
  const reader = getReader(); // strict reads + submission
  const ctx = { policyId: dep.script.policyId, scriptAddress: dep.script.scriptAddress, roleKeys };

  const deps: AdvanceDeps = {
    scriptAddress: ctx.scriptAddress,
    policyId: ctx.policyId,
    utxos: (role: CheckpointRole) => { requireHeld(dep, role, addresses); return reader.addressUtxos(addresses[role]); },
    lotState: (lotName) => readLotState(reader, ctx, lotName),
    tip: () => reader.tip(),
    txDetail: (h) => reader.txDetail(h),
    async build({ role, lot, collateral, spendable, advance: adv }) {
      const { params, costModels } = await reader.protocolParams(); // strict: never falls back to default cost models
      return buildAdvanceTx({
        appliedCode: dep.script.appliedCode, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress,
        role, roleAddress: addresses[role], rolePkh: roleKeys[role], lot, collateral, spendable, advance: adv,
        evaluator: provider, costModels, protocol: params, coinsPerUtxoByte: BigInt(params.coinsPerUtxoSize ?? 4310),
      });
    },
    async sign(role, unsignedTx, expectedTxHash) {
      const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: loadMnemonic(role) } });
      await wallet.init();
      if ((await wallet.getChangeAddress()) !== addresses[role]) throw new Error(`the ${role} mnemonic does not derive the registry address; refusing to sign`);
      const signed = await wallet.signTx(unsignedTx);
      if (resolveTxHash(signed) !== expectedTxHash) throw new Error("signing changed the transaction id; refusing to continue");
      return signed;
    },
    submit: (tx) => reader.submitTx(tx),
    verify: (e) => verifyAdvance(reader, ctx, e),
    journal: advanceJournalFile(),
    async confirm(prompt) {
      if (has("--yes")) { console.log("--yes given: skipping the confirmation prompt."); return true; }
      if (!process.stdin.isTTY) { console.log("\nNo interactive terminal for confirmation. Run this in a terminal (or pass --yes)."); return false; }
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try { return (await rl.question(prompt)).trim().toLowerCase() === "advance"; } finally { rl.close(); }
    },
    log: (l) => console.log(redact(l)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => new Date().toISOString(),
  };

  process.exitCode = await runAdvance(deps, {
    lotName: lotArg, role: roleArg as CheckpointRole | undefined, advance,
    dryRun: has("--dry-run"), recover: has("--recover"), resubmit: has("--resubmit"), timeoutMs: timeout * 1000, pollMs: 10_000,
  });
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
