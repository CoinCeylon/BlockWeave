// Node-only helpers for the Cardano scripts (not imported by the app bundle).
import fs from "node:fs";
import path from "node:path";

/** Walks up from cwd to the repo root (the dir containing contracts/cardano/plutus.json). */
export function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "contracts", "cardano", "plutus.json"))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error("Run from inside the BlockWeave repo (could not find contracts/cardano/plutus.json).");
}

export const blueprintPath = () => path.join(repoRoot(), "contracts", "cardano", "plutus.json");
export const secretsDir = () => path.join(repoRoot(), ".secrets");
export const devWalletsPath = () => path.join(secretsDir(), "dev-wallets.json");
export const deploymentsDir = () => path.join(repoRoot(), "deployments");
