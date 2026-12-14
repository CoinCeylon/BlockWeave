import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generatePackCode, hashPackCode } from "../../src/lib/packs/codes";
import { FilePackStore, type PackRecord, type PackStore } from "../../src/lib/packs/store";
import type { LotCheck, LotSource, PackDeps } from "../../src/lib/packs/service";

export const LOT = "ab".repeat(32);

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "teatrail-packs-"));

/** A lot source whose answer the test controls. */
export function fakeLots(initial: LotCheck = { exported: true }) {
  const state = { answer: initial, calls: 0, fail: false };
  const lots: LotSource = {
    async check() {
      state.calls++;
      if (state.fail) throw new Error("chain unreachable");
      return state.answer;
    },
  };
  return { state, lots };
}

export async function setup(opts: { source?: "chain" | "mock"; exported?: boolean } = {}) {
  const dir = tmpDir();
  const store: PackStore = new FilePackStore(dir);
  const fake = fakeLots(opts.exported === false ? { exported: false, reason: "The lot has not been exported yet." } : { exported: true });
  let clock = 1_800_000_000_000;
  const deps: PackDeps = { store, lots: fake.lots, now: () => (clock += 1000) };
  const code = generatePackCode();
  const rec: PackRecord = { packHash: hashPackCode(code), lotName: LOT, source: opts.source ?? "chain", batch: "t", createdAt: 1, policyId: "p".repeat(56), mockStage: "Exported" };
  await store.register(rec);
  return { dir, store, deps, code, rec, lots: fake };
}

export const files = (dir: string, sub: string) => fs.readdirSync(path.join(dir, sub));
