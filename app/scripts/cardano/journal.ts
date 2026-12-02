// Small JSON journals under .secrets/ (git-ignored). They hold PUBLIC data only (tx hashes and
// signed transaction CBOR), but they are the recovery record, so they are written atomically and a
// corrupt file is an error, never silently replaced by an empty one.
import fs from "node:fs";
import path from "node:path";
import { secretsDir } from "./paths";
import type { Journal } from "./mintRunner";
import type { AdvanceJournal } from "./advanceRunner";
import type { RoleName } from "../../src/lib/cardano/script";

export const mintJournalPath = () => path.join(secretsDir(), "mint-journal.json");
export const preparePendingPath = () => path.join(secretsDir(), "prepare-pending.json");

export function writeJsonAtomic(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function readJson<T>(file: string, empty: T): T {
  if (!fs.existsSync(file)) return empty;
  const raw = fs.readFileSync(file, "utf8");
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`${file} is not valid JSON. It is the recovery record for submitted transactions: do not delete it. Fix or restore it (keep a copy), then re-run.`);
  }
}

export const mintJournalFile = (file = mintJournalPath()) => ({
  read: (): Journal => {
    const j = readJson<Journal>(file, { entries: [] });
    if (!j || !Array.isArray(j.entries)) throw new Error(`${file} has an unexpected shape; refusing to continue.`);
    return j;
  },
  write: (j: Journal) => writeJsonAtomic(file, j),
});

export const advanceJournalPath = () => path.join(secretsDir(), "advance-journal.json");

export const advanceJournalFile = (file = advanceJournalPath()) => ({
  read: (): AdvanceJournal => {
    const j = readJson<AdvanceJournal>(file, { entries: [] });
    if (!j || !Array.isArray(j.entries)) throw new Error(`${file} has an unexpected shape; refusing to continue.`);
    return j;
  },
  write: (j: AdvanceJournal) => writeJsonAtomic(file, j),
});

export const preparePendingFile =(file = preparePendingPath()) => ({
  read: (): Partial<Record<RoleName, string>> => readJson<Partial<Record<RoleName, string>>>(file, {}),
  write: (m: Partial<Record<RoleName, string>>) => writeJsonAtomic(file, m),
});
