// Applies the role registry to the compiled validator and writes a PUBLIC deployment
// manifest (no secrets): deployments/<name>.json.
//
//   npm run cardano:derive -- --dev                      # roles from .secrets/dev-wallets.json -> deployments/preprod-dev.json
//   npm run cardano:derive -- --roles roles.json --name preprod-demo
//   npm run cardano:derive -- --roles roles.json --v2 --name preprod-v2-dev   # schema v2 (contracts/cardano/plutus.v2.json)
//     roles.json: { "estate": "addr_test1... or 56-hex key hash", "factory": ..., ... }
//   npm run cardano:derive -- --dev --name preprod-demo --auctioneer addr_test1... --exporter addr_test1...
//     Hybrid: roles come from the dev wallets, except the ones given as flags (here two Lace accounts that sign on stage).
//     --estate --factory --broker --auctioneer --exporter each take an address or a 56-hex key hash. --name is required
//     with an override, and the result can never be named preprod-dev (that deployment holds the real dev lots).
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolvePaymentKeyHash } from "@meshsdk/core";
import { ROLES, deriveScript, lotTrackerCode, normalizeRegistry, type Blueprint, type Registry } from "../../src/lib/cardano/script";
import { blueprintPath, deploymentsDir, devWalletsPath, repoRoot } from "./paths";

const V2 = process.argv.includes("--v2");
/** schema v2 is a different script: its blueprint is plutus.v2.json until the cutover replaces plutus.json */
const blueprintFile = () => (V2 ? path.join(repoRoot(), "contracts", "cardano", "plutus.v2.json") : blueprintPath());

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const toKeyHash = (v: string) => (/^[0-9a-fA-F]{56}$/.test(v.trim()) ? v.trim() : resolvePaymentKeyHash(v.trim()));

function loadRoles(): { raw: Record<string, string>; name: string } {
  if (process.argv.includes("--dev")) {
    const w = JSON.parse(fs.readFileSync(devWalletsPath(), "utf8")).wallets;
    const raw: Record<string, string> = Object.fromEntries(ROLES.map((r) => [r, w[r].address]));
    const overridden = ROLES.filter((r) => arg(r) !== undefined);
    for (const r of overridden) raw[r] = arg(r)!;
    const name = arg("name") ?? (V2 ? "preprod-v2-dev" : "preprod-dev");
    if (overridden.length) {
      if (arg("name") === undefined) throw new Error(`--name is required when overriding roles (${overridden.join(", ")}): a hybrid registry is a different deployment`);
      if (name === "preprod-dev" || name === "preprod-v2-dev") throw new Error(`a deployment with overridden roles cannot be named ${name}`);
      console.log(`Hybrid registry: ${overridden.join(", ")} from the flags, the other roles from the dev wallets.`);
    }
    return { raw, name };
  }
  const f = arg("roles");
  if (!f) throw new Error("pass --dev or --roles <file.json>");
  return { raw: JSON.parse(fs.readFileSync(f, "utf8")), name: arg("name") ?? (V2 ? "preprod-v2-demo" : "preprod-demo") };
}

function git(args: string[]) {
  try { return execFileSync("git", args, { cwd: repoRoot() }).toString().trim(); } catch { return "unknown"; }
}

const { raw, name } = loadRoles();
const registry: Registry = normalizeRegistry(Object.fromEntries(ROLES.map((r) => {
  if (!raw[r]) throw new Error(`roles file is missing "${r}"`);
  return [r, [toKeyHash(raw[r])]];
})) as Registry);

const bp: Blueprint = JSON.parse(fs.readFileSync(blueprintFile(), "utf8"));
const compiled = lotTrackerCode(bp);
const d = deriveScript(compiled, registry);

const manifest = {
  network: "preprod",
  schemaVersion: V2 ? 2 : 1,
  blueprintFile: V2 ? "plutus.v2.json" : "plutus.json",
  aikenVersion: bp.preamble.compiler.version,
  plutusVersion: bp.preamble.plutusVersion,
  sourceCommit: git(["rev-parse", "HEAD"]),
  sourceDirty: git(["status", "--porcelain", "--", "contracts/cardano"]) !== "",
  blueprintCompiledCodeSha256: createHash("sha256").update(compiled).digest("hex"),
  appliedScriptSha256: createHash("sha256").update(d.appliedCode).digest("hex"),
  policyId: d.policyId,
  scriptAddress: d.scriptAddress,
  roles: Object.fromEntries(ROLES.map((r) => [r, registry[r][0]])),
};
fs.mkdirSync(deploymentsDir(), { recursive: true });
const out = path.join(deploymentsDir(), `${name}.json`);
fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");
console.log(`Wrote ${out}\n`);
console.log(`policyId      ${manifest.policyId}\nscriptAddress ${manifest.scriptAddress}`);
console.log(`\nFor app/.env.local:\nNEXT_PUBLIC_LOT_POLICY_ID=${manifest.policyId}\nNEXT_PUBLIC_LOT_TRACKER_ADDRESS=${manifest.scriptAddress}`);
