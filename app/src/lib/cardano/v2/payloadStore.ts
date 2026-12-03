// Content-addressed store for PUBLIC checkpoint envelopes, keyed by their checkpoint digest.
//
// Because the key is the digest of the content, the store cannot hold a wrong payload under a right key without
// being detected: every read re-computes the digest and refuses a mismatch (PayloadCorruptError). A payload that
// is missing is `null` (the read model shows it as "unavailable", never as verified).
//
// Order of operations around a transaction (spec section 7): put() the payload BEFORE submitting the transaction,
// so a confirmed checkpoint can never point at a digest nobody can open. On-chain proof does not guarantee
// off-chain availability; that is the store's job.
//
// This file is environment-neutral (no node:fs). The file-backed server store is in payloadStoreFile.ts.
import { canonicalize, digestOfCanonical } from "./canonical";
import { envelopeCanonical, envelopeProblems, type CheckpointEnvelopeV2 } from "./envelope";

export class PayloadCorruptError extends Error {}

export interface PayloadStore {
  /** Stores a well-formed envelope and returns its digest. Idempotent. */
  put(envelope: CheckpointEnvelopeV2): Promise<string>;
  /** The envelope stored under `digest`, verified; null when there is none. Throws PayloadCorruptError on a mismatch. */
  get(digest: string): Promise<CheckpointEnvelopeV2 | null>;
  has(digest: string): Promise<boolean>;
}

const HEX64 = /^[0-9a-f]{64}$/;
export const isDigest = (s: unknown): s is string => typeof s === "string" && HEX64.test(s);

/** What is stored for an envelope: its canonical JSON text, and the digest that names it. */
export async function encodeForStore(envelope: CheckpointEnvelopeV2): Promise<{ digest: string; text: string }> {
  const problems = envelopeProblems(envelope);
  if (problems.length) throw new Error(`refusing to store an invalid envelope: ${problems.join("; ")}`);
  const text = envelopeCanonical(envelope);
  return { digest: await digestOfCanonical(text), text };
}

/** Reads stored text back into an envelope, proving it is exactly the content the digest names. */
export async function decodeFromStore(digest: string, text: string): Promise<CheckpointEnvelopeV2> {
  let parsed: CheckpointEnvelopeV2;
  try { parsed = JSON.parse(text); } catch { throw new PayloadCorruptError(`payload ${digest.slice(0, 12)}… is not valid JSON`); }
  let canon: string;
  try { canon = canonicalize(parsed); } catch (e) { throw new PayloadCorruptError(`payload ${digest.slice(0, 12)}… is not canonical JSON: ${(e as Error).message}`); }
  if (canon !== text) throw new PayloadCorruptError(`payload ${digest.slice(0, 12)}… is not stored in canonical form`);
  if ((await digestOfCanonical(canon)) !== digest) throw new PayloadCorruptError(`payload ${digest.slice(0, 12)}… does not hash to its key`);
  const problems = envelopeProblems(parsed);
  if (problems.length) throw new PayloadCorruptError(`payload ${digest.slice(0, 12)}… is not a valid envelope: ${problems.join("; ")}`);
  return parsed;
}

/** In-memory store: tests, and a cache in front of a durable one. */
export class MemoryPayloadStore implements PayloadStore {
  private m = new Map<string, string>();
  async put(envelope: CheckpointEnvelopeV2): Promise<string> {
    const { digest, text } = await encodeForStore(envelope);
    const have = this.m.get(digest);
    if (have !== undefined && have !== text) throw new PayloadCorruptError(`a different payload is already stored under ${digest.slice(0, 12)}…`);
    this.m.set(digest, text);
    return digest;
  }
  async get(digest: string): Promise<CheckpointEnvelopeV2 | null> {
    if (!isDigest(digest)) throw new Error("a digest is 64 lowercase hex characters");
    const text = this.m.get(digest);
    return text === undefined ? null : decodeFromStore(digest, text);
  }
  async has(digest: string): Promise<boolean> { return isDigest(digest) && this.m.has(digest); }
  /** test hook: overwrite what is stored, to simulate corruption */
  corrupt(digest: string, text: string) { this.m.set(digest, text); }
}
