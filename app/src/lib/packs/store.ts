// Durable pack storage. One small file per pack and one per claim, in a folder, no database.
//
//   <dir>/packs/<packHash>.json    what the generator registered (immutable)
//   <dir>/claims/<packHash>.json   who claimed it first (written once)
//
// The claim is atomic: the claim record is written completely to a temporary file, flushed to disk, and then
// hard-linked to its final name. A hard link fails with EEXIST if the name is taken, and the file appears whole or not
// at all. So of any number of simultaneous claims (threads or separate processes) exactly one creates the file; every
// loser then reads the winner's complete record. Records survive restarts. Files hold only hashes, never a raw code or
// a raw device token.
//
// A file that cannot be read or parsed is an ERROR, never "not claimed": a corrupt store must not let a pack be claimed twice.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { isHash } from "./codes";

export type PackSource = "chain" | "mock";
export type MockStage = "Harvested" | "Processed" | "Brokered" | "Sold" | "Exported";

export type PackRecord = {
  packHash: string;
  lotName: string; // 64 hex
  source: PackSource;
  /** chain packs: the policy id of the deployment the lot belongs to (checked again when the pack is used) */
  policyId?: string;
  /** specimen packs only: the stage the demo lot is said to be at */
  mockStage?: MockStage;
  batch: string;
  createdAt: number;
};

export type ClaimRecord = { packHash: string; deviceHash: string; claimedAt: number };

export class PackStoreError extends Error {}

export interface PackStore {
  /** Adds a pack. Throws if the hash is already registered. */
  register(pack: PackRecord): Promise<void>;
  get(packHash: string): Promise<{ pack: PackRecord; claim: ClaimRecord | null } | null>;
  /** Atomic first-claim-wins. `won` is true for exactly one caller per pack; `claim` is always the winning record. */
  claim(packHash: string, deviceHash: string, now: number): Promise<{ won: boolean; claim: ClaimRecord }>;
}

function need(h: string): string {
  if (!isHash(h)) throw new PackStoreError("not a pack hash");
  return h;
}

export class FilePackStore implements PackStore {
  private readonly packs: string;
  private readonly claims: string;
  private readonly tmp: string;

  constructor(readonly dir: string) {
    this.packs = path.join(dir, "packs");
    this.claims = path.join(dir, "claims");
    this.tmp = path.join(dir, "tmp");
    for (const d of [this.packs, this.claims, this.tmp]) fs.mkdirSync(d, { recursive: true });
  }

  /** Writes `data` completely, flushes it, then links it to `final`. Returns false if `final` already exists. */
  private async createExclusive(final: string, data: string): Promise<boolean> {
    const tmp = path.join(this.tmp, `${process.pid}-${randomBytes(8).toString("hex")}.tmp`);
    const fd = await fs.promises.open(tmp, "wx", 0o600);
    try {
      await fd.writeFile(data, "utf8");
      await fd.sync();
    } finally {
      await fd.close();
    }
    try {
      await fs.promises.link(tmp, final);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    } finally {
      await fs.promises.unlink(tmp).catch(() => {});
    }
  }

  private async readJson<T>(file: string): Promise<T | null> {
    let text: string;
    try {
      text = await fs.promises.readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new PackStoreError("the pack store could not be read");
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new PackStoreError("the pack store has a damaged record");
    }
  }

  async register(pack: PackRecord): Promise<void> {
    need(pack.packHash);
    const ok = await this.createExclusive(path.join(this.packs, `${pack.packHash}.json`), JSON.stringify(pack));
    if (!ok) throw new PackStoreError("that pack is already registered");
  }

  async get(packHash: string) {
    need(packHash);
    const pack = await this.readJson<PackRecord>(path.join(this.packs, `${packHash}.json`));
    if (!pack) return null;
    if (pack.packHash !== packHash) throw new PackStoreError("the pack store has a damaged record");
    const claim = await this.readJson<ClaimRecord>(path.join(this.claims, `${packHash}.json`));
    if (claim && (claim.packHash !== packHash || !isHash(claim.deviceHash))) throw new PackStoreError("the pack store has a damaged record");
    return { pack, claim };
  }

  async claim(packHash: string, deviceHash: string, now: number) {
    need(packHash);
    need(deviceHash);
    const mine: ClaimRecord = { packHash, deviceHash, claimedAt: now };
    const won = await this.createExclusive(path.join(this.claims, `${packHash}.json`), JSON.stringify(mine));
    if (won) return { won: true, claim: mine };
    const existing = await this.readJson<ClaimRecord>(path.join(this.claims, `${packHash}.json`));
    if (!existing || existing.packHash !== packHash || !isHash(existing.deviceHash)) throw new PackStoreError("the pack store has a damaged record");
    return { won: false, claim: existing };
  }
}
