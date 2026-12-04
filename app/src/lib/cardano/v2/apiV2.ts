// Schema v2 HTTP layer, framework-neutral: a read API with a short cache, and one handler per route that takes a
// standard Request and returns a standard Response. The Next route files are thin wrappers around these, so every
// route (status codes, redaction, refusals) is tested here without a running server.
//
//   GET  /api/cardano/v2/config            deployment, parties, limits, and the wire fields of every stage's form
//   GET  /api/cardano/v2/lots              every v2 lot with its verified history
//   GET  /api/cardano/v2/lots/<64-hex>     one lot (404 unknown, 400 malformed, 422 unreadable present state)
//   GET  /api/cardano/v2/payloads/<digest> a stored PUBLIC checkpoint envelope (404 when missing, 422 when corrupt)
//   POST /api/cardano/v2/tx/prepare        unsigned mint or checkpoint for the wallet; the payload is stored first
//   POST /api/cardano/v2/tx/submit         adds the wallet's witness to a transaction THIS server prepared, submits
//   GET  /api/cardano/v2/tx/status/<hash>  pending / confirmed / expired
//   POST /api/cardano/v2/wallet            which registered role does this address play?
//
// Errors are redacted (the Blockfrost key never appears) and unexpected ones are not echoed.
import { STAGES } from "../../types";
import { TtlCache, TxRequestError, httpError, partiesFromRoles, type PublicChainConfig } from "../chainApi";
import { identify, submitSigned, txStatus, type TxReader } from "../chainTx";
import type { LotViewContext, LotViewReader } from "../lotView";
import { MAX_QUANTITY, MAX_TEXT_BYTES } from "./codecs";
import { MAX_EVIDENCE_COMMITMENTS, wireFieldsOf, type CheckpointEnvelopeV2, type WireField } from "./envelope";
import { getChainLotV2, listChainLotsV2, type ChainLotListV2, type ChainLotV2 } from "./lotView";
import { isDigest, type PayloadStore } from "./payloadStore";
import { prepareAdvanceV2, prepareMintV2, type TxContextV2 } from "./chainTx";
import type { Stage } from "../../types";

export type PublicChainConfigV2 = Omit<PublicChainConfig, "source"> & {
  source: "cardano";
  schemaVersion: 2;
  /** for building forms: the wire fields of each stage's group, in order */
  stages: Record<Stage, WireField[]>;
  limits: { maxTextBytes: number; maxQuantity: string; maxEvidenceCommitments: number };
};

export type ChainApiV2 = {
  config(): PublicChainConfigV2;
  lots(): Promise<ChainLotListV2>;
  lot(lotName: string): Promise<ChainLotV2 | null>;
  payload(digest: string): Promise<CheckpointEnvelopeV2 | null>;
  invalidate(): void;
};

export type ChainApiV2Deps = {
  reader: LotViewReader;
  ctx: LotViewContext;
  store: PayloadStore;
  ttlMs?: number;
  now?: () => number;
  writable: boolean;
  writeError: string | null;
};

export function createChainApiV2(d: ChainApiV2Deps): ChainApiV2 {
  const now = d.now ?? Date.now;
  const ttl = d.ttlMs ?? 10_000;
  const lists = new TtlCache<ChainLotListV2>(ttl, now);
  const lotsByName = new TtlCache<ChainLotV2 | null>(ttl, now);
  const cfg: PublicChainConfigV2 = {
    source: "cardano", schemaVersion: 2, network: "preprod", policyId: d.ctx.policyId, scriptAddress: d.ctx.scriptAddress,
    parties: partiesFromRoles(d.ctx.roleKeys), writable: d.writable, writeError: d.writable ? null : d.writeError,
    stages: Object.fromEntries(STAGES.map((s) => [s, wireFieldsOf(s)])) as Record<Stage, WireField[]>,
    limits: { maxTextBytes: MAX_TEXT_BYTES, maxQuantity: MAX_QUANTITY.toString(), maxEvidenceCommitments: MAX_EVIDENCE_COMMITMENTS },
  };
  return {
    config: () => cfg,
    lots: () => lists.get("all", () => listChainLotsV2(d.reader, d.ctx, d.store)),
    // a lot that is not found is NOT cached: a just-minted lot may be a few seconds behind Blockfrost
    lot: (name) => lotsByName.get(name, () => getChainLotV2(d.reader, d.ctx, d.store, name), (v) => v !== null),
    payload: (digest) => d.store.get(digest),
    invalidate: () => { lists.clear(); lotsByName.clear(); },
  };
}

export type ServerV2 = {
  api: ChainApiV2;
  /** the Blockfrost key, used only to redact messages */
  secret: string;
  tx: { reader: TxReader; ctx: TxContextV2 } | null;
  txError: string | null;
};

export type HandlersV2 = {
  config(): Promise<Response>;
  lots(): Promise<Response>;
  lot(name: string): Promise<Response>;
  payload(digest: string): Promise<Response>;
  prepare(req: Request): Promise<Response>;
  submit(req: Request): Promise<Response>;
  status(req: Request, hash: string): Promise<Response>;
  wallet(req: Request): Promise<Response>;
};

const HEX64 = /^[0-9a-f]{64}$/;

/** `getServer` may throw ChainConfigError (503) on every call until the configuration is fixed. */
export function createHandlersV2(getServer: () => ServerV2): HandlersV2 {
  const run = async (fn: (s: ServerV2) => Promise<Response>): Promise<Response> => {
    let secret = "";
    try {
      const s = getServer();
      secret = s.secret;
      return await fn(s);
    } catch (e) {
      const { status, error } = httpError(e, [secret]);
      return Response.json({ error }, { status });
    }
  };
  const body = async (req: Request): Promise<Record<string, any>> => {
    const b = (await req.json().catch(() => null)) as Record<string, any> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new TxRequestError("Send a JSON body.");
    return b;
  };
  const needTx = (s: ServerV2) => {
    if (!s.tx) throw new TxRequestError(s.txError ?? "Wallet transactions are not available on this server.", 409);
    return s.tx;
  };

  return {
    config: () => run(async (s) => Response.json(s.api.config())),
    lots: () => run(async (s) => Response.json(await s.api.lots())),
    lot: (name) => run(async (s) => {
      if (!HEX64.test(name)) return Response.json({ error: "A lot name is 64 lowercase hex characters." }, { status: 400 });
      const lot = await s.api.lot(name);
      return lot ? Response.json(lot) : Response.json({ error: "No passport found for this lot on this deployment." }, { status: 404 });
    }),
    payload: (digest) => run(async (s) => {
      if (!isDigest(digest)) return Response.json({ error: "A payload digest is 64 lowercase hex characters." }, { status: 400 });
      const env = await s.api.payload(digest);
      return env ? Response.json(env) : Response.json({ error: "No public record is stored under this digest." }, { status: 404 });
    }),
    prepare: (req) => run(async (s) => {
      const tx = needTx(s);
      const b = await body(req);
      if (b.kind === "mint") return Response.json(await prepareMintV2(tx.reader, tx.ctx, { address: b.address, lot: b.lot }));
      if (b.kind === "advance") return Response.json(await prepareAdvanceV2(tx.reader, tx.ctx, { address: b.address, lotName: b.lotName, group: b.group, eventAt: b.eventAt, evidenceCommitments: b.evidenceCommitments }));
      throw new TxRequestError('kind must be "mint" or "advance".');
    }),
    submit: (req) => run(async (s) => {
      const tx = needTx(s);
      const b = await body(req);
      const out = await submitSigned(tx.reader, tx.ctx, { unsignedTx: b.unsignedTx, witnessSet: b.witnessSet, token: b.token });
      s.api.invalidate(); // the chain is about to change: do not serve a cached list
      return Response.json(out);
    }),
    status: (req, hash) => run(async (s) => {
      const tx = needTx(s);
      const ttl = Number(new URL(req.url).searchParams.get("ttl") ?? "0");
      const st = await txStatus(tx.reader, hash, ttl);
      if (st.state === "confirmed") s.api.invalidate();
      return Response.json(st);
    }),
    wallet: (req) => run(async (s) => {
      const b = await body(req);
      const w = identify(b.address, s.api.config().parties.reduce((a, p) => ({ ...a, [p.role]: p.id }), {} as Parameters<typeof identify>[1]));
      return Response.json({ address: w.address, pkh: w.pkh, role: w.role });
    }),
  };
}

