// Loads the deployment the scripts act on and PROVES it is consistent before any transaction is
// built: the manifest's policy id / script address / hashes are recomputed from the compiled
// blueprint and the registry, and the estate wallet address must carry the registry's estate key.
// Public data only; no mnemonics.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { deserializeAddress } from "@meshsdk/core";
import { ROLES, deriveScript, lotTrackerCode, normalizeRegistry, type Blueprint, type DerivedScript, type Registry, type RoleName } from "../../src/lib/cardano/script";
import { blueprintPath, deploymentsDir } from "./paths";

export type Manifest = {
  network: string;
  plutusVersion: string;
  blueprintCompiledCodeSha256: string;
  appliedScriptSha256: string;
  policyId: string;
  scriptAddress: string;
  roles: Record<RoleName, string>;
};

export type Deployment = {
  name: string;
  manifest: Manifest;
  registry: Registry;
  script: DerivedScript;
};

export function loadDeployment(name = "preprod-dev"): Deployment {
  const file = path.join(deploymentsDir(), `${name}.json`);
  if (!fs.existsSync(file)) throw new Error(`${file} not found. Run \`npm run cardano:derive -- --dev\` first.`);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as Manifest;
  if (manifest.network !== "preprod") throw new Error(`deployment "${name}" is for ${manifest.network}, not preprod`);

  const registry = normalizeRegistry(Object.fromEntries(ROLES.map((r) => [r, [manifest.roles?.[r]]])) as Registry);
  const bp: Blueprint = JSON.parse(fs.readFileSync(blueprintPath(), "utf8"));
  const compiled = lotTrackerCode(bp);
  const script = deriveScript(compiled, registry);

  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const problems: string[] = [];
  if (sha(compiled) !== manifest.blueprintCompiledCodeSha256) problems.push("the compiled contract (plutus.json) changed since the manifest was derived");
  if (sha(script.appliedCode) !== manifest.appliedScriptSha256) problems.push("the applied script differs from the manifest");
  if (script.policyId !== manifest.policyId) problems.push(`policy id: manifest ${manifest.policyId}, recomputed ${script.policyId}`);
  if (script.scriptAddress !== manifest.scriptAddress) problems.push(`script address: manifest ${manifest.scriptAddress}, recomputed ${script.scriptAddress}`);
  if (problems.length)
    throw new Error(`Deployment "${name}" is inconsistent:\n  - ${problems.join("\n  - ")}\nRe-run \`npm run cardano:derive -- --dev\` (this changes the policy id: lots minted under the old one stay on the old script).`);

  return { name, manifest, registry, script };
}

/** Checks the wallet address belongs to the role's registered key hash; returns that key hash. */
export function assertRoleAddress(dep: Deployment, role: RoleName, address: string): string {
  const pkh = deserializeAddress(address).pubKeyHash;
  if (pkh !== dep.registry[role][0]) throw new Error(`the ${role} wallet address does not carry the ${role} key registered in the deployment`);
  return pkh;
}
