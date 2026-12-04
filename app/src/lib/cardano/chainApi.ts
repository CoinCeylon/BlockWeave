// D7a: the read-only API the UI's chain data source talks to. Pure logic (the routes under
// src/app/api/cardano/ are thin wrappers): a short in-memory cache with in-flight de-duplication, the public
// config (including the registered dev parties), and the mapping of failures to HTTP answers.
//
// Safety: reads only. Nothing here signs, builds or submits a transaction, and nothing here ever puts the
// Blockfrost project id in a response (errors are redacted and unexpected ones are not echoed at all).
import { ROLES, type RoleName } from "./script";
import { ChainViewError, getChainLot, listChainLots, ROLE_LABEL, type ChainLot, type ChainLotList, type LotViewContext, type LotViewReader } from "./lotView";
import type { Party } from "../types";

export type PublicChainConfig = {
  source: "cardano";
  network: "preprod";
  policyId: string;
  scriptAddress: string;
  /** the registered role keys as UI parties (id = payment key hash) */
  parties: Party[];
  /** true when this server can prepare transactions for a wallet to sign (needs the compiled contract) */
  writable: boolean;
  /** why writes are off (null when writable) */
  writeError: string | null;
};

export type ChainApi = {
  config(): PublicChainConfig;
  lots(): Promise<ChainLotList>;
  lot(lotName: string): Promise<ChainLot | null>;
  /** drop cached reads, e.g. right after a transaction was submitted */
  invalidate(): void;
};

export type ChainApiDeps = {
  reader: LotViewReader;
  ctx: LotViewContext;
  network?: "preprod";
  ttlMs?: number;
  now?: () => number;
  /** this server can prepare transactions for a wallet (it has the compiled contract) */
  writable?: boolean;
  writeError?: string | null;
};

/** The registered role keys as UI parties. Names match the labels the lot history uses. */
export function partiesFromRoles(roleKeys: Record<RoleName, string>): Party[] {
  return ROLES.map((r) => ({ id: roleKeys[r], name: ROLE_LABEL[r], role: r }));
}

/** Caches successes for `ttlMs`; concurrent callers share one request; failures are never cached. */
export class TtlCache<V> {
  private hits = new Map<string, { at: number; value: V }>();
  private flying = new Map<string, Promise<V>>();
  /** forget cached successes (a write just changed the chain); in-flight reads finish but are not kept */
  clear() { this.hits.clear(); this.flying.clear(); }
  constructor(private ttlMs: number, private now: () => number) {}
  async get(key: string, load: () => Promise<V>, cacheable: (v: V) => boolean = () => true): Promise<V> {
    const hit = this.hits.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.value;
    const pending = this.flying.get(key);
    if (pending) return pending;
    const p = load().then(
      (v) => { if (cacheable(v)) this.hits.set(key, { at: this.now(), value: v }); this.flying.delete(key); return v; },
      (e) => { this.flying.delete(key); throw e; },
    );
    this.flying.set(key, p);
    return p;
  }
}

export function createChainApi(deps: ChainApiDeps): ChainApi {
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? 10_000;
  const lists = new TtlCache<ChainLotList>(ttl, now);
  const lotsByName = new TtlCache<ChainLot | null>(ttl, now);
  const cfg: PublicChainConfig = {
    source: "cardano", network: deps.network ?? "preprod", policyId: deps.ctx.policyId, scriptAddress: deps.ctx.scriptAddress,
    parties: partiesFromRoles(deps.ctx.roleKeys), writable: deps.writable ?? false, writeError: deps.writable ? null : (deps.writeError ?? "Wallet transactions are not available on this server."),
  };
  return {
    config: () => cfg,
    lots: () => lists.get("all", () => listChainLots(deps.reader, deps.ctx)),
    // a lot that is not found is NOT cached: a just-minted lot may be a few seconds behind Blockfrost
    lot: (name) => lotsByName.get(name, () => getChainLot(deps.reader, deps.ctx, name), (v) => v !== null),
    invalidate: () => { lists.clear(); lotsByName.clear(); },
  };
}

// ---- failures as HTTP answers ----------------------------------------------------------------------

export class ChainConfigError extends Error {}

/** A problem with a write request or with the wallet's state, safe to show to the user. */
export class TxRequestError extends Error {
  constructor(message: string, readonly status: 400 | 409 | 422 = 400) { super(message); }
}

/** Maps a failure to a status and a message that is safe to show. Unexpected errors are not echoed. */
export function httpError(e: unknown, secrets: string[] = []): { status: number; error: string } {
  const clean = (s: string) => secrets.reduce((t, x) => (x ? t.split(x).join("[redacted]") : t), s);
  if (e instanceof ChainConfigError) return { status: 503, error: clean(e.message) };
  if (e instanceof TxRequestError) return { status: e.status, error: clean(e.message) };
  if (e instanceof ChainViewError) return { status: 422, error: clean(e.message) };
  const name = (e as { constructor?: { name?: string } })?.constructor?.name;
  if (name === "PayloadCorruptError") return { status: 422, error: clean(String((e as Error).message)) };
  if (name === "BlockfrostError") {
    // a 4xx from the submit endpoint is the node refusing the transaction (not a problem with our key or rate limit)
    const st = (e as { status?: number }).status;
    const refused = typeof st === "number" && st >= 400 && st < 500 && st !== 401 && st !== 403 && st !== 429;
    return { status: refused ? 422 : 502, error: clean(String((e as Error).message)) };
  }
  return { status: 500, error: "Unexpected error while reading the chain." };
}
