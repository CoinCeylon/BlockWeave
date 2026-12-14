// Where pack data lives. Shared by the server routes and the generator script so both always agree.
//   TEATRAIL_PACKS_DIR (explicit), else <repo>/.data/packs/<name>, where <name> is the deployment (chain mode) or "mock".
// .data/ is git-ignored. The folder holds only hashes, but it is still private to the server: never publish it.
import path from "node:path";

export type Env = Record<string, string | undefined>;

export const isLiveChain = (env: Env = process.env) => env.NEXT_PUBLIC_DATA_SOURCE === "chain";

export function packsDir(env: Env = process.env, cwd: string = process.cwd()): string {
  const explicit = env.TEATRAIL_PACKS_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const root = path.basename(cwd) === "app" ? path.dirname(cwd) : cwd;
  const name = isLiveChain(env) ? (env.TEATRAIL_DEPLOYMENT?.trim() || "preprod-dev") : "mock";
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Error("TEATRAIL_DEPLOYMENT must be a plain deployment name.");
  return path.join(root, ".data", "packs", name);
}
