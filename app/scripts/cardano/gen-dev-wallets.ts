// Generates 5 DISPOSABLE Cardano Preprod wallets (estate, factory, broker, auctioneer,
// exporter) for CLI smoke tests. Mnemonics go to <repo>/.secrets/dev-wallets.json, which
// must be git-ignored; the script refuses to write if it is not. Never fund these on mainnet.
//
//   npm run cardano:wallets            # create (refuses to overwrite)
//   npm run cardano:wallets -- --show  # print public addresses only
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { MeshWallet, resolvePaymentKeyHash } from "@meshsdk/core";
import { ROLES, type RoleName } from "../../src/lib/cardano/script";
import { devWalletsPath, repoRoot, secretsDir } from "./paths";

type DevWallets = {
  network: "preprod";
  warning: string;
  wallets: Record<RoleName, { mnemonic: string[]; address: string; paymentKeyHash: string }>;
};

async function main() {
  const file = devWalletsPath();
  if (process.argv.includes("--show")) return show(JSON.parse(fs.readFileSync(file, "utf8")));
  if (fs.existsSync(file)) {
    console.log(`${file} already exists, not overwriting. Use --show to print the addresses.`);
    return show(JSON.parse(fs.readFileSync(file, "utf8")));
  }
  // Safety: refuse unless git ignores the secrets file.
  try {
    execFileSync("git", ["check-ignore", "-q", file], { cwd: repoRoot() });
  } catch {
    throw new Error(`${file} is not git-ignored. Add ".secrets/" to .gitignore first.`);
  }
  const out: DevWallets = { network: "preprod", warning: "DISPOSABLE TEST KEYS. Never use on mainnet, never commit.", wallets: {} as DevWallets["wallets"] };
  for (const role of ROLES) {
    const words = MeshWallet.brew() as string[];
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = (await wallet.getChangeAddress());
    out.wallets[role] = { mnemonic: words, address, paymentKeyHash: resolvePaymentKeyHash(address) };
  }
  fs.mkdirSync(secretsDir(), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2), { mode: 0o600 });
  console.log(`Wrote ${file} (git-ignored).`);
  show(out);
}

function show(w: DevWallets) {
  console.log("\nFund each address from https://docs.cardano.org/cardano-testnets/tools/faucet (Preprod):\n");
  for (const role of ROLES) console.log(`${role.padEnd(11)} ${w.wallets[role].address}\n${"".padEnd(11)} pkh ${w.wallets[role].paymentKeyHash}`);
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
