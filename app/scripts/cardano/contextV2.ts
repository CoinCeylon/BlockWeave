// Everything the schema-v2 proof commands share: the v2 deployment (proved consistent with the compiled v2 contract),
// the strict Blockfrost reader, the evaluator, the public payload store, and the role wallets' PUBLIC addresses.
// No mnemonic is read here; only `signWith` (called after the typed confirmation) ever loads one.
import path from "node:path";
import readline from "node:readline/promises";
import { BlockfrostProvider, MeshWallet, deserializeAddress, resolveTxHash } from "@meshsdk/core";
import { StrictBlockfrost } from "../../src/lib/cardano/blockfrost";
import { V2_TARGET, loadServerChainConfig, loadSigningMaterial, type ServerChainConfig } from "../../src/lib/cardano/serverConfig";
import { ROLES, type RoleName } from "../../src/lib/cardano/script";
import { FilePayloadStore } from "../../src/lib/cardano/v2/payloadStoreFile";
import { getChainLotV2 } from "../../src/lib/cardano/v2/lotView";
import type { PayloadStore } from "../../src/lib/cardano/v2/payloadStore";
import { loadAddresses, loadEnv, loadMnemonic, redact, registerSecret } from "./chain";
import { readJson, writeJsonAtomic } from "./journal";
import { repoRoot, secretsDir } from "./paths";
import type { StepJournal } from "./stepRunnerV2";
import { checkLotV2 } from "./verifyV2";

export type ContextV2 = {
  cfg: ServerChainConfig;
  appliedCode: string;
  addresses: Record<RoleName, string>;
  reader: StrictBlockfrost;
  evaluator: BlockfrostProvider;
  store: PayloadStore;
  payloadDir: string;
  lotCtx: { policyId: string; scriptAddress: string; roleKeys: Record<RoleName, string> };
};

/** The folder of public checkpoint records: TEATRAIL_PAYLOAD_DIR, else .secrets/payloads/<deployment> (git-ignored, and outliving any one worktree). Point the dev server at the same folder. */
export function payloadDirV2(cfg: ServerChainConfig): string {
  const fromEnv = process.env.TEATRAIL_PAYLOAD_DIR?.trim();
  return fromEnv ? path.resolve(fromEnv) : path.join(secretsDir(), "payloads", cfg.deploymentName);
}

export function loadContextV2(): ContextV2 {
  loadEnv();
  const cfg = loadServerChainConfig(process.env, repoRoot(), V2_TARGET);
  registerSecret(cfg.blockfrostProjectId);
  const { appliedCode } = loadSigningMaterial(cfg); // proves the compiled v2 contract reproduces the manifest
  const addresses = loadAddresses();
  for (const r of ROLES) {
    const pkh = deserializeAddress(addresses[r]).pubKeyHash;
    if (pkh !== cfg.roles[r]) throw new Error(`the ${r} wallet address does not carry the ${r} key registered in deployment ${cfg.deploymentName}`);
  }
  const payloadDir = payloadDirV2(cfg);
  return {
    cfg, appliedCode, addresses,
    reader: new StrictBlockfrost({ projectId: cfg.blockfrostProjectId }),
    evaluator: new BlockfrostProvider(cfg.blockfrostProjectId),
    store: new FilePayloadStore(payloadDir),
    payloadDir,
    lotCtx: { policyId: cfg.policyId, scriptAddress: cfg.scriptAddress, roleKeys: cfg.roles },
  };
}

export const journalPathV2 = () => path.join(secretsDir(), "v2-journal.json");

/** The recovery record: written atomically; a corrupt file is an error, never silently replaced. */
export const stepJournalFile = (file = journalPathV2()) => ({
  read: (): StepJournal => {
    const j = readJson<StepJournal>(file, { entries: [] });
    if (!j || !Array.isArray(j.entries)) throw new Error(`${file} has an unexpected shape; refusing to continue.`);
    return j;
  },
  write: (j: StepJournal) => writeJsonAtomic(file, j),
});

/** Signs with the role's own wallet, only after the typed confirmation. Refuses if the mnemonic is not the registered wallet or the tx id changes. */
export async function signWith(ctx: ContextV2, role: RoleName, unsignedTx: string, expectedTxHash: string): Promise<string> {
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: loadMnemonic(role) } });
  await wallet.init();
  if ((await wallet.getChangeAddress()) !== ctx.addresses[role]) throw new Error(`the ${role} mnemonic does not derive the registry address; refusing to sign`);
  const signed = await wallet.signTx(unsignedTx);
  if (resolveTxHash(signed) !== expectedTxHash) throw new Error("signing changed the transaction id; refusing to continue");
  return signed;
}

/** Reads the lot back from chain and the store, and checks it. Used after every confirmed step. */
export async function verifyOnChain(ctx: ContextV2, lotName: string, want: Parameters<typeof checkLotV2>[1]) {
  const lot = await getChainLotV2(ctx.reader, ctx.lotCtx, ctx.store, lotName);
  return checkLotV2(lot, want);
}

/** A typed confirmation; refuses to run without a terminal (so it can never be skipped by a pipe). */
export async function typedConfirm(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) { console.log("\nNo interactive terminal for confirmation. Run this in a terminal."); return false; }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(prompt)).trim().toLowerCase() === "go"; } finally { rl.close(); }
}

export const logLine = (l: string) => console.log(redact(l));
export const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const flag = (argv: string[]) => ({
  has: (f: string) => argv.includes(f),
  get: (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; },
});
