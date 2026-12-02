// Prints the tADA balance of the five dev wallets from Blockfrost (Preprod). Read-only:
// it uses public addresses only and never loads a mnemonic.
//   npm run cardano:balances
import { assess } from "../../src/lib/cardano/funding";
import { balanceTable, fetchBalances, getReader, loadAddresses, loadEnv, redact } from "./chain";
import { fmtAda } from "../../src/lib/cardano/funding";
import { policyFromArgs } from "./fundRunner";

async function main() {
  loadEnv();
  const policy = policyFromArgs(process.argv.slice(2));
  const rows = await fetchBalances(getReader(), loadAddresses());
  const by = new Map(rows.map((r) => [r.role, assess(r, policy)]));
  console.log("\nCardano Preprod dev wallet balances\n");
  console.log(balanceTable(rows, (r) => {
    const a = by.get(r.role)!;
    return a.status === "needs-funding" ? `NEEDS FUNDING (${a.reason})` : a.status === "donor" ? `ok, can donate up to ${fmtAda(a.spendableLovelace)}` : "ok";
  }));
  const total = rows.reduce((s, r) => s + r.lovelace, 0n);
  console.log(`\nTotal: ${fmtAda(total)} tADA. "collateral" = has a pure-ADA UTxO of at least ${fmtAda(policy.collateralLovelace)} tADA (needed for script txs).`);
  const needy = rows.filter((r) => by.get(r.role)!.status === "needs-funding").length;
  if (needy) console.log(`${needy} wallet(s) need funding. Preview a top-up with: npm run cardano:fund -- --dry-run`);
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
