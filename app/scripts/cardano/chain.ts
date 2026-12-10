// Shared helpers for the dev-wallet scripts. Node-only.
// Secrets rule: the Blockfrost id and mnemonics are only ever held in memory, never printed;
// every message that reaches the console goes through redact().
import fs from "node:fs";
import path from "node:path";
import { BlockfrostProvider, type UTxO } from "@meshsdk/core";
import { StrictBlockfrost } from "./blockfrost";
import { ROLES, type RoleName } from "../../src/lib/cardano/script";
import { fmtAda, type WalletBalance } from "../../src/lib/cardano/funding";
import { devWalletsPath, repoRoot, secretsDir, secretsRoot } from "./paths";

// ---- secret hygiene --------------------------------------------------------
const secrets = new Set<string>();
export const registerSecret = (s?: string) => { if (s && s.length >= 8) secrets.add(s); };
export function redact(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join("[redacted]");
  return out;
}

// ---- env -------------------------------------------------------------------
/** Minimal .env parser (CRLF-safe). Never overrides variables that are already set. */
function loadEnvFile(file: string) {
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
    if (!(key in process.env)) process.env[key] = val;
  }
}

/** Reads app/.env.local first (what Next.js uses), then the repo-root .env.local. */
export function loadEnv() {
  const root = repoRoot();
  const files = [path.join(root, "app", ".env.local"), path.join(root, ".env.local"), path.join(secretsRoot(), "app", ".env.local"), path.join(secretsRoot(), ".env.local")];
  for (const f of new Set(files)) if (fs.existsSync(f)) loadEnvFile(f);
}

/** Reads (balances, tx status) go through the strict client; Mesh's provider is only used to submit. */
export function getReader(): StrictBlockfrost {
  getProvider(); // validates + registers the key for redaction
  return new StrictBlockfrost({ projectId: process.env.BLOCKFROST_PROJECT_ID!.trim() });
}

export function getProvider(): BlockfrostProvider {
  const id = process.env.BLOCKFROST_PROJECT_ID?.trim();
  if (!id || /^preprodX+$/i.test(id)) throw new Error("BLOCKFROST_PROJECT_ID is not set. Put it in app/.env.local (or the repo-root .env.local).");
  if (!id.startsWith("preprod")) throw new Error("BLOCKFROST_PROJECT_ID is not a Preprod project (it must start with \"preprod\"). Refusing to continue.");
  registerSecret(id);
  return new BlockfrostProvider(id);
}

// ---- wallet registry -------------------------------------------------------
type DevWalletsFile = { network?: string; wallets: Record<RoleName, { mnemonic: string[]; address: string }> };

function readDevWallets(): DevWalletsFile {
  const f = devWalletsPath();
  if (!fs.existsSync(f)) throw new Error(`${f} not found. Run \`npm run cardano:wallets\` first.`);
  const w = JSON.parse(fs.readFileSync(f, "utf8")) as DevWalletsFile;
  if (w.network && w.network !== "preprod") throw new Error(`dev wallets file is for "${w.network}", expected preprod`);
  for (const r of ROLES) if (!w.wallets?.[r]?.address) throw new Error(`dev wallets file has no ${r} wallet`);
  return w;
}

/** Public data only: the returned object never contains mnemonics. */
export function loadAddresses(): Record<RoleName, string> {
  const w = readDevWallets();
  return Object.fromEntries(ROLES.map((r) => [r, w.wallets[r].address])) as Record<RoleName, string>;
}

/** Only called after the user confirmed a transfer, and only for donor roles. */
export function loadMnemonic(role: RoleName): string[] {
  const words = readDevWallets().wallets[role].mnemonic;
  registerSecret(words.join(" "));
  return words;
}

// ---- chain reads -----------------------------------------------------------
export type UtxoSource = { addressUtxos(address: string): Promise<UTxO[]> };

export async function fetchBalances(src: UtxoSource, addresses: Record<RoleName, string>): Promise<WalletBalance[]> {
  const out: WalletBalance[] = [];
  for (const role of ROLES) {
    const utxos = await src.addressUtxos(addresses[role]);
    let total = 0n;
    let largestPure = 0n;
    for (const u of utxos) {
      const ada = BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
      total += ada;
      if (u.output.amount.length === 1 && ada > largestPure) largestPure = ada;
    }
    out.push({ role, address: addresses[role], lovelace: total, utxoCount: utxos.length, largestPureAdaUtxo: largestPure });
  }
  return out;
}

// ---- display ---------------------------------------------------------------
export const shortAddr = (a: string) => `${a.slice(0, 14)}…${a.slice(-6)}`;

export function balanceTable(rows: WalletBalance[], status?: (r: WalletBalance) => string, before?: Map<RoleName, bigint>): string {
  const head = ["role".padEnd(11), "address".padEnd(21), "tADA".padStart(16), "utxos".padStart(5), "collateral", ...(before ? ["change".padStart(16)] : []), ...(status ? ["status"] : [])];
  const lines = [head.join("  ")];
  for (const r of rows) {
    const cols = [
      r.role.padEnd(11), shortAddr(r.address).padEnd(21), fmtAda(r.lovelace).padStart(16), String(r.utxoCount).padStart(5),
      (r.largestPureAdaUtxo >= 5_000_000n ? "ok" : "none").padEnd(10),
    ];
    if (before) { const d = r.lovelace - (before.get(r.role) ?? 0n); cols.push(`${d >= 0n ? "+" : ""}${fmtAda(d)}`.padStart(16)); }
    if (status) cols.push(status(r));
    lines.push(cols.join("  "));
  }
  return lines.join("\n");
}

// ---- pending-funding marker (public tx hashes only) -------------------------
export const pendingPath = () => path.join(secretsDir(), "funding-pending.json");
export function readPending(): string[] {
  try { return (JSON.parse(fs.readFileSync(pendingPath(), "utf8")).txHashes as string[]) ?? []; } catch { return []; }
}
export function writePending(txHashes: string[]) {
  fs.mkdirSync(secretsDir(), { recursive: true });
  fs.writeFileSync(pendingPath(), JSON.stringify({ updatedAt: new Date().toISOString(), txHashes }, null, 2));
}
