// Server side only (Next route handlers). Finds the deployment manifest and the Blockfrost project id.
// The project id comes from the environment (app/.env.local), is checked to be a Preprod key, is used
// only to build the strict client, and is never returned to the browser.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { BlockfrostProvider } from "@meshsdk/core";
import { ROLES, deriveScript, lotTrackerCode, normalizeRegistry, type Blueprint, type Registry, type RoleName } from "./script";
import { StrictBlockfrost } from "./blockfrost";
import { ChainConfigError, createChainApi, type ChainApi } from "./chainApi";
import type { TxContext, TxReader } from "./chainTx";
import { createMidnightSaleVerifier, midnightVerifierConfigFromEnv } from "../midnight/saleVerifier";
import type { SaleVerifier } from "./saleHandoff";

export type ServerChainConfig = {
  network: "preprod";
  policyId: string;
  scriptAddress: string;
  roles: Record<RoleName, string>;
  blockfrostProjectId: string;
  /** the repo root the manifest was found under (where contracts/cardano/plutus.json lives) */
  repoRoot: string;
  /** the manifest's own fingerprints, used to prove the compiled contract still matches the deployment */
  fingerprints: { blueprintCompiledCodeSha256?: string; appliedScriptSha256?: string };
  /** 1 (the minted v1 deployment) or 2 (schema v2, a different script) */
  schemaVersion: 1 | 2;
  /** the blueprint file under contracts/cardano that this deployment was derived from */
  blueprintFile: string;
  /** the deployment manifest's name, e.g. preprod-dev */
  deploymentName: string;
};

/** Which deployment to load: v1 reads TEATRAIL_DEPLOYMENT (default preprod-dev); v2 reads TEATRAIL_DEPLOYMENT_V2 (default preprod-v2-dev). */
export type ConfigTarget = { schema: 1 | 2; nameVar: string; defaultName: string };
export const V1_TARGET: ConfigTarget = { schema: 1, nameVar: "TEATRAIL_DEPLOYMENT", defaultName: "preprod-dev" };
export const V2_TARGET: ConfigTarget = { schema: 2, nameVar: "TEATRAIL_DEPLOYMENT_V2", defaultName: "preprod-v2-dev" };

const HEX56 = /^[0-9a-f]{56}$/;

type Env = Record<string, string | undefined>;

/**
 * Next.js only loads app/.env.local, but the CLI scripts (and the team's setup) also read the repo-root
 * .env.local. So when the variable is not in the environment, look in both files, for that ONE variable.
 */
function projectIdFromEnvFiles(repoRoot: string): string | undefined {
  for (const f of [path.join(repoRoot, "app", ".env.local"), path.join(repoRoot, ".env.local")]) {
    let text: string;
    try { text = fs.readFileSync(/*turbopackIgnore: true*/ f, "utf8"); } catch { continue; }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 1 || line.slice(0, eq).trim() !== "BLOCKFROST_PROJECT_ID") continue;
      const v = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
      if (v) return v;
    }
  }
  return undefined;
}

/** Reads deployments/<name>.json (searching upward from cwd) and the Blockfrost key. Throws ChainConfigError with a fix. */
export function loadServerChainConfig(env: Env = process.env, cwd: string = process.cwd(), target: ConfigTarget = V1_TARGET): ServerChainConfig {
  const name = (env[target.nameVar] ?? target.defaultName).trim();
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new ChainConfigError(`${target.nameVar} must be a plain deployment name such as ${target.defaultName}.`);

  let file: string | null = null;
  let dir = cwd;
  for (let i = 0; i < 6 && !file; i++) {
    const f = path.join(dir, "deployments", `${name}.json`);
    if (fs.existsSync(f)) file = f;
    else dir = path.dirname(dir);
  }
  const repoRoot = file ? path.dirname(path.dirname(file)) : cwd;
  if (!file) throw new ChainConfigError(`Deployment manifest deployments/${name}.json was not found. Run \`npm run cardano:derive -- --dev\` from app/ first.`);

  let m: Record<string, any>;
  try { m = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8")); } catch { throw new ChainConfigError(`deployments/${name}.json is not valid JSON.`); }
  const manifestSchema = m.schemaVersion === 2 ? 2 : 1;
  if (manifestSchema !== target.schema) throw new ChainConfigError(`deployment "${name}" is schema v${manifestSchema}, but this server part needs schema v${target.schema}.`);
  if (m.network !== "preprod") throw new ChainConfigError(`deployment "${name}" is for ${String(m.network)}; only Preprod is supported.`);
  if (typeof m.policyId !== "string" || !HEX56.test(m.policyId)) throw new ChainConfigError(`deployment "${name}" has no valid policyId.`);
  if (typeof m.scriptAddress !== "string" || !m.scriptAddress.startsWith("addr_test1")) throw new ChainConfigError(`deployment "${name}" has no valid Preprod scriptAddress.`);
  const roles = {} as Record<RoleName, string>;
  for (const r of ROLES) {
    const k = m.roles?.[r];
    if (typeof k !== "string" || !HEX56.test(k)) throw new ChainConfigError(`deployment "${name}" has no valid ${r} key.`);
    roles[r] = k;
  }

  const id = (env.BLOCKFROST_PROJECT_ID ?? projectIdFromEnvFiles(repoRoot))?.trim();
  if (!id || /^preprodX+$/i.test(id)) throw new ChainConfigError("BLOCKFROST_PROJECT_ID is not set. Put it in app/.env.local and restart the dev server.");
  if (!id.startsWith("preprod")) throw new ChainConfigError("BLOCKFROST_PROJECT_ID is not a Preprod project (it must start with \"preprod\").");

  return {
    network: "preprod", policyId: m.policyId, scriptAddress: m.scriptAddress, roles, blockfrostProjectId: id, repoRoot,
    fingerprints: { blueprintCompiledCodeSha256: m.blueprintCompiledCodeSha256, appliedScriptSha256: m.appliedScriptSha256 },
    schemaVersion: manifestSchema, deploymentName: name,
    blueprintFile: typeof m.blueprintFile === "string" && /^[A-Za-z0-9._-]+\.json$/.test(m.blueprintFile) ? m.blueprintFile : "plutus.json",
  };
}

/**
 * Loads the compiled contract, applies the deployment's registry and PROVES it reproduces the manifest's
 * policy id, script address and fingerprints. Only then can the server build transactions for wallets.
 * (The browser never receives the contract: it only ever sees unsigned transactions.)
 */
export function loadSigningMaterial(cfg: ServerChainConfig): { appliedCode: string } {
  const file = path.join(cfg.repoRoot, "contracts", "cardano", cfg.blueprintFile);
  let bp: Blueprint;
  try { bp = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8")); } catch { throw new ChainConfigError(`contracts/cardano/${cfg.blueprintFile} was not found next to the deployment, so wallet transactions cannot be built.`); }
  const registry = normalizeRegistry(Object.fromEntries(ROLES.map((r) => [r, [cfg.roles[r]]])) as Registry);
  const compiled = lotTrackerCode(bp);
  const script = deriveScript(compiled, registry);
  const sha = (x: string) => createHash("sha256").update(x).digest("hex");
  const problems: string[] = [];
  if (cfg.fingerprints.blueprintCompiledCodeSha256 && sha(compiled) !== cfg.fingerprints.blueprintCompiledCodeSha256) problems.push("the compiled contract changed since the deployment was derived");
  if (cfg.fingerprints.appliedScriptSha256 && sha(script.appliedCode) !== cfg.fingerprints.appliedScriptSha256) problems.push("the applied script differs from the manifest");
  if (script.policyId !== cfg.policyId) problems.push("the recomputed policy id differs from the manifest");
  if (script.scriptAddress !== cfg.scriptAddress) problems.push("the recomputed script address differs from the manifest");
  if (problems.length) throw new ChainConfigError(`The deployment is inconsistent (${problems.join("; ")}). Re-run \`npm run cardano:derive\`.`);
  return { appliedCode: script.appliedCode };
}

export type ChainServer = {
  api: ChainApi;
  /** the Blockfrost project id: only ever used to redact it from messages */
  secret: string;
  /** present when the server can build transactions for a wallet to sign; otherwise `txError` says why not */
  tx: { reader: TxReader; ctx: TxContext } | null;
  txError: string | null;
};

let singleton: ChainServer | null = null;

/**
 * Person B: the Midnight SaleVerifier, turned on by MIDNIGHT_AUCTIONEER_PK in app/.env.local. Without it the
 * server refuses "midnight" sales (chainTx says so) and the Auction page offers the demo-manual sale. A
 * malformed key is reported in the server log rather than taking the Cardano writes down with it.
 */
export function midnightSaleVerifier(env: Env = process.env): SaleVerifier | undefined {
  try {
    const cfg = midnightVerifierConfigFromEnv(env);
    return cfg ? createMidnightSaleVerifier(cfg) : undefined;
  } catch (e) {
    console.error(`[teatrail] Midnight sale verification is OFF: ${(e as Error).message}`);
    return undefined;
  }
}

/** One server (and one cache) per process. Config problems throw ChainConfigError and are retried on the next request. */
export function getChainServer(): ChainServer {
  if (singleton) return singleton;
  const cfg = loadServerChainConfig();
  const reader = new StrictBlockfrost({ projectId: cfg.blockfrostProjectId });
  const roleKeys = cfg.roles;

  let tx: ChainServer["tx"] = null;
  let txError: string | null = null;
  try {
    const { appliedCode } = loadSigningMaterial(cfg);
    tx = {
      reader,
      ctx: {
        policyId: cfg.policyId, scriptAddress: cfg.scriptAddress, appliedCode, roleKeys,
        evaluator: new BlockfrostProvider(cfg.blockfrostProjectId), // script evaluation only; reads go through the strict client
        secret: createHash("sha256").update(`teatrail-submit-v1:${cfg.blockfrostProjectId}`).digest("hex"),
        saleVerifier: midnightSaleVerifier(),
      },
    };
  } catch (e) {
    txError = e instanceof ChainConfigError ? e.message : "Wallet transactions are not available on this server.";
  }

  singleton = {
    secret: cfg.blockfrostProjectId,
    api: createChainApi({ reader, ctx: { policyId: cfg.policyId, scriptAddress: cfg.scriptAddress, roleKeys }, writable: tx !== null, writeError: txError }),
    tx,
    txError,
  };
  return singleton;
}

/** Read-only view of the server (kept for the read routes). */
export function getChainApi(): { api: ChainApi; secret: string } {
  const { api, secret } = getChainServer();
  return { api, secret };
}
