// READ ONLY: is a (Lace) wallet address ready to sign a Cardano checkpoint in the app? It needs a pure-ADA collateral
// UTxO of 5 to 10 tADA AND a second pure-ADA UTxO of at least 4 tADA for the fee. Reads public chain data for the
// addresses you pass; needs no wallet, no key and no mnemonic. Never paste a seed phrase anywhere.
//
//   npm run cardano:check-address -- --address addr_test1...  [--address addr_test1...]
//   npm run cardano:check-address -- --auctioneer addr_test1... --exporter addr_test1...
// Exit 0 when every address is ready, 1 otherwise.
import { getReader, loadEnv, redact } from "./chain";
import { fmtAda } from "../../src/lib/cardano/funding";
import { isPureAda, lovelaceOf } from "../../src/lib/cardano/mintTx";
import { assessPrep, CHECKPOINT_PREP } from "../../src/lib/cardano/utxoPrep";

export async function checkAddress(reader: { addressUtxos(a: string): Promise<import("@meshsdk/core").UTxO[]> }, label: string, address: string): Promise<{ ready: boolean; lines: string[] }> {
  if (!/^addr_test1[0-9a-z]{50,}$/.test(address)) return { ready: false, lines: [`${label}: this is not a Preprod address (it must start with addr_test1). Copy the RECEIVE address of the Preprod account.`] };
  const utxos = await reader.addressUtxos(address);
  const total = utxos.reduce((a, u) => a + lovelaceOf(u), 0n);
  const pure = utxos.filter(isPureAda).map((u) => fmtAda(lovelaceOf(u)));
  const lines = [`${label}: ${fmtAda(total)} tADA in ${utxos.length} UTxO(s)${pure.length ? ` (pure ADA: ${pure.join(", ")})` : ""}`];
  if (utxos.length === 0) return { ready: false, lines: [...lines, "  NOT READY: no funds. Fund it from the Preprod faucet (at least 10 tADA)."] };
  const prep = assessPrep(utxos, CHECKPOINT_PREP);
  if (prep.status === "ready") return { ready: true, lines: [...lines, `  READY: collateral ${fmtAda(lovelaceOf(prep.collateral))} tADA and a fee UTxO of ${fmtAda(lovelaceOf(prep.spend))} tADA.`] };
  if (prep.status === "split") return { ready: false, lines: [...lines, "  NOT READY: no separate collateral UTxO. In Lace set Settings > Collateral (5 tADA), or send 5 tADA from this account to itself."] };
  return { ready: false, lines: [...lines, `  NOT READY: ${prep.reason}`] };
}

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const targets: [string, string][] = [];
  argv.forEach((a, i) => { if (/^--(address|auctioneer|exporter|estate|factory|broker)$/.test(a) && argv[i + 1]) targets.push([a === "--address" ? "address" : a.slice(2), argv[i + 1].trim()]); });
  if (targets.length === 0) throw new Error("pass --address <addr_test1...> (or --auctioneer / --exporter)");
  const reader = getReader();
  let all = true;
  for (const [label, addr] of targets) {
    const r = await checkAddress(reader, label, addr);
    r.lines.forEach((l) => console.log(redact(l)));
    if (!r.ready) all = false;
  }
  console.log(all ? "\nALL READY" : "\nNOT READY");
  process.exitCode = all ? 0 : 1;
}

if (require.main === module) main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
