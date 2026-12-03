// File-backed PayloadStore for the server (Node only): one canonical JSON file per digest, `<dir>/<digest>.json`.
// Writes are atomic (temp file then rename), the digest is validated before it touches a path (no traversal), and
// every read re-verifies the content against its name. Good enough for a demo server; swap in a database or IPFS
// behind the same interface when the team decides where public payloads live.
import fs from "node:fs";
import path from "node:path";
import type { CheckpointEnvelopeV2 } from "./envelope";
import { PayloadCorruptError, decodeFromStore, encodeForStore, isDigest, type PayloadStore } from "./payloadStore";

export class FilePayloadStore implements PayloadStore {
  constructor(private dir: string) {}
  private file(digest: string): string {
    if (!isDigest(digest)) throw new Error("a digest is 64 lowercase hex characters");
    return path.join(this.dir, `${digest}.json`);
  }
  async put(envelope: CheckpointEnvelopeV2): Promise<string> {
    const { digest, text } = await encodeForStore(envelope);
    const f = this.file(digest);
    await fs.promises.mkdir(this.dir, { recursive: true });
    try {
      const have = await fs.promises.readFile(f, "utf8");
      if (have !== text) throw new PayloadCorruptError(`a different payload is already stored under ${digest.slice(0, 12)}…`);
      return digest; // already there, identical
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
    await fs.promises.writeFile(tmp, text, "utf8");
    await fs.promises.rename(tmp, f);
    return digest;
  }
  async get(digest: string): Promise<CheckpointEnvelopeV2 | null> {
    const f = this.file(digest);
    let text: string;
    try { text = await fs.promises.readFile(f, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
    return decodeFromStore(digest, text);
  }
  async has(digest: string): Promise<boolean> {
    if (!isDigest(digest)) return false;
    try { await fs.promises.access(this.file(digest)); return true; } catch { return false; }
  }
}
