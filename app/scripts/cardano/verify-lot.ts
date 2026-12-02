// Read-only: checks a lot passport against the chain. Needs only the Blockfrost key.
//
//   npm run cardano:verify -- --latest            the newest confirmed mint in the local journal
//   npm run cardano:verify -- --lot <64-hex name> any lot under the deployed policy
// Exit code 0 when every check passes, 1 otherwise.
import { getReader, loadAddresses, loadEnv, redact } from "./chain";
import { assertRoleAddress, loadDeployment } from "./context";
import { ROLES } from "../../src/lib/cardano/script";
import { verifyJourney } from "./advanceVerify";
import { mintJournalFile } from "./journal";
import { verifyLot } from "./mintVerify";

async function main() {
  loadEnv();
  const argv = process.argv.slice(2);
  const get = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };

  const dep = loadDeployment();
  const estatePkh = assertRoleAddress(dep, "estate", loadAddresses().estate);
  const ctx = { policyId: dep.script.policyId, scriptAddress: dep.script.scriptAddress, estatePkh };

  let lot = get("lot")?.trim().toLowerCase();
  let expect: Parameters<typeof verifyLot>[3] = {};
  if (!lot) {
    if (!argv.includes("--latest")) throw new Error("pass --latest or --lot <64-hex lot name>");
    const confirmed = mintJournalFile().read().entries.filter((e) => e.status === "confirmed");
    const last = confirmed[confirmed.length - 1];
    if (!last) throw new Error("no confirmed mint in .secrets/mint-journal.json; pass --lot <name>");
    lot = last.lotName;
    expect = { txHash: last.txHash, datum: last.datum, seed: last.seed };
  }

  const reader = getReader();
  const r = await verifyLot(reader, ctx, lot, expect);
  console.log(`\nLot ${r.unit}\n  policy ${ctx.policyId}\n  script ${ctx.scriptAddress}\n  mint tx ${r.txHash ?? "(unknown)"}\n`);
  for (const c of r.checks) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : ` -- ${c.detail}`}`);
  if (r.datum) console.log(`\nCurrent datum: ${JSON.stringify(r.datum)}`);

  // D4: the whole journey, every transaction that touched the NFT, in order
  const addresses = loadAddresses();
  const roleKeys = Object.fromEntries(ROLES.map((role) => [role, assertRoleAddress(dep, role, addresses[role])])) as Record<(typeof ROLES)[number], string>;
  const j = await verifyJourney(reader, { policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, roleKeys }, lot);
  console.log("\nJOURNEY (every transaction that touched the NFT, oldest first)");
  j.steps.forEach((s, n) => console.log(`  ${n === 0 ? "mint      " : `checkpoint ${n}`}  ${s.stage.padEnd(9)}  held by ${s.role ?? "unregistered key"}  tx ${s.txHash}${s.note ? `  "${s.note}"` : ""}`));
  for (const c of j.checks) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : ` -- ${c.detail}`}`);

  const ok = r.ok && j.ok;
  console.log(ok ? "\nVERIFIED" : "\nNOT VERIFIED");
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => { console.error(redact(String(e?.message ?? e))); process.exit(1); });
