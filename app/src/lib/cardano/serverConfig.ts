// Server side only (Next route handlers). Finds the deployment manifest and the Blockfrost project id.
// The project id comes from the environment (app/.env.local), is checked to be a Preprod key, is used
// only to build the strict client, and is never returned to the browser.
import fs from "node:fs";
import path from "node:path";
import { ROLES, type RoleName } from "./script";
import { StrictBlockfrost } from "./blockfrost";
import { ChainConfigError, createChainApi, type ChainApi } from "./chainApi";

export type ServerChainConfig = {
  network: "preprod";
  policyId: string;
  scriptAddress: string;
  roles: Record<RoleName, string>;
  blockfrostProjectId: string;
};

const HEX56 = /^[0-9a-f]{56}$/;

type Env = Record<string, string | undefined>;

/**
 * Next.js only loads app/.env.local, but the CLI scripts (and the team's setup) also read the repo-root
 * .env.local. So when the variable is not in the environment, look in both files, for that ONE variable.
 */
function projectIdFromEnvFiles(repoRoot: string): string | undefined {
  for (const f of [path.join(repoRoot, "app", ".env.local"), path.join(repoRoot, ".env.local")]) {
    let text: string;
    try { text = fs.readFileSync(f, "utf8"); } catch { continue; }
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
export function loadServerChainConfig(env: Env = process.env, cwd: string = process.cwd()): ServerChainConfig {
  const name = (env.TEATRAIL_DEPLOYMENT ?? "preprod-dev").trim();
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new ChainConfigError("TEATRAIL_DEPLOYMENT must be a plain deployment name such as preprod-dev.");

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
  try { m = JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw new ChainConfigError(`deployments/${name}.json is not valid JSON.`); }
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

  return { network: "preprod", policyId: m.policyId, scriptAddress: m.scriptAddress, roles, blockfrostProjectId: id };
}

let singleton: { api: ChainApi; secret: string } | null = null;

/** One API (and one cache) per server process. Config problems throw ChainConfigError and are retried on the next request. */
export function getChainApi(): { api: ChainApi; secret: string } {
  if (singleton) return singleton;
  const cfg = loadServerChainConfig();
  singleton = {
    secret: cfg.blockfrostProjectId,
    api: createChainApi({
      reader: new StrictBlockfrost({ projectId: cfg.blockfrostProjectId }),
      ctx: { policyId: cfg.policyId, scriptAddress: cfg.scriptAddress, roleKeys: cfg.roles },
    }),
  };
  return singleton;
}
