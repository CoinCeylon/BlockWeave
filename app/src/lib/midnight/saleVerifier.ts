// Server side only. Checks a Sold sale against the Midnight auction's PUBLIC ledger before the
// server writes it to Cardano as a "midnight" sale. Reads the indexer directly: no wallet, no proof
// server, no private state. Plugs into getChainServer() as `saleVerifier`.
//
// The five checks (all on public ledger fields):
//   1. the auction exists and is CLOSED with a sale (winningPrice > 0)
//   2. lotId     == lotName            (the auction is for this Cardano lot)
//   3. winner    == sale.winner
//   4. winningPrice == sale.priceLkr
//   5. auctioneer == our auctioneer key (the contract code is public: anyone could deploy a copy
//      for the same lot and pick their own winner, so checks 1-4 alone prove nothing)
import type { Sale } from "@/lib/types";
import type { SaleVerifier } from "@/lib/cardano/saleHandoff";

const HEX64 = /^[0-9a-f]{64}$/;

/** The public fields of a sealed auction the verifier needs, as lower-case hex / numbers. */
export type AuctionPublicView = {
  phase: "BIDDING" | "REVEAL" | "CLOSED";
  lotId: string;
  auctioneer: string;
  winner: string;
  winningPrice: bigint;
};

export type VerifyResult = { ok: true } | { ok: false; reason: string };

/** Pure check, no network. Reasons are shown to the auctioneer word for word. */
export function checkSale(view: AuctionPublicView | null, sale: Sale, lotName: string, auctioneerPk: string): VerifyResult {
  if (!view) return { ok: false, reason: "Auction not found on Midnight" };
  if (view.auctioneer !== auctioneerPk.toLowerCase()) return { ok: false, reason: "Auction was not run by TeaTrail" };
  if (view.phase !== "CLOSED") return { ok: false, reason: "Auction is still open" };
  if (view.winningPrice <= 0n) return { ok: false, reason: "Auction closed with no sale" };
  if (view.lotId !== lotName.toLowerCase()) return { ok: false, reason: "Auction is for a different lot" };
  if (view.winner !== sale.winner.toLowerCase()) return { ok: false, reason: "Winner does not match the auction" };
  if (view.winningPrice !== BigInt(sale.priceLkr)) return { ok: false, reason: "Price does not match the auction" };
  return { ok: true };
}

export type MidnightVerifierConfig = {
  indexer: string;
  indexerWS: string;
  /** our auctioneer's Midnight public key (64 hex), the `auctioneer` field of every TeaTrail auction */
  auctioneerPk: string;
};

/** Reads an auction's public view from the indexer. Returns null if no contract lives at the address. */
export type AuctionReader = (address: string) => Promise<AuctionPublicView | null>;

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export function indexerAuctionReader(cfg: Pick<MidnightVerifierConfig, "indexer" | "indexerWS">): AuctionReader {
  return async (address) => {
    // Loaded lazily so the Midnight WASM is only pulled in when a verification actually runs.
    const [{ indexerPublicDataProvider }, { ContractState }, { ledger, Phase }] = await Promise.all([
      import("@midnight-ntwrk/midnight-js-indexer-public-data-provider"),
      import("@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime"),
      import("./generated/index.js"),
    ]);
    const read = await indexerPublicDataProvider(cfg.indexer, cfg.indexerWS).queryContractState(address);
    if (read === null) return null;
    if (read.contractState.era !== "v9") throw new Error("Expected a ledger 9 contract state");
    return viewFromLedger(ledger(read.contractState.deserialize({ v9: ContractState }).data), Phase);
  };
}

/** Turns the compiled contract's decoded ledger into the view the checks use. */
export function viewFromLedger(
  l: { phase: number; lotId: Uint8Array; auctioneer: Uint8Array; winner: Uint8Array; winningPrice: bigint },
  Phase: Record<number, string>,
): AuctionPublicView {
  return {
    phase: Phase[l.phase] as AuctionPublicView["phase"],
    lotId: hex(l.lotId),
    auctioneer: hex(l.auctioneer),
    winner: hex(l.winner),
    winningPrice: l.winningPrice,
  };
}

/** Midnight's own Preview indexer (no API key). The TeaTrail auctions run on Preview. */
export const PREVIEW_INDEXER = {
  indexer: "https://indexer.preview.midnight.network/api/v4/graphql",
  indexerWS: "wss://indexer.preview.midnight.network/api/v4/graphql/ws",
};

/**
 * The verifier config from the server environment (app/.env.local):
 *   MIDNIGHT_AUCTIONEER_PK   required to turn verification on (printed by `npm run service` at start)
 *   MIDNIGHT_INDEXER / MIDNIGHT_INDEXER_WS   optional, default Midnight Preview
 * Returns null when MIDNIGHT_AUCTIONEER_PK is not set (the server then refuses "midnight" sales and the UI
 * offers the labelled demo-manual sale). Throws if the key is set but malformed.
 */
export function midnightVerifierConfigFromEnv(env: Record<string, string | undefined> = process.env): MidnightVerifierConfig | null {
  const pk = env.MIDNIGHT_AUCTIONEER_PK?.trim().toLowerCase();
  if (!pk) return null;
  if (!HEX64.test(pk)) throw new Error("MIDNIGHT_AUCTIONEER_PK must be 64 hex characters");
  return {
    indexer: env.MIDNIGHT_INDEXER?.trim() || PREVIEW_INDEXER.indexer,
    indexerWS: env.MIDNIGHT_INDEXER_WS?.trim() || PREVIEW_INDEXER.indexerWS,
    auctioneerPk: pk,
  };
}

/** The SaleVerifier for getChainServer(). `read` is injectable for tests. */
export function createMidnightSaleVerifier(cfg: MidnightVerifierConfig, read: AuctionReader = indexerAuctionReader(cfg)): SaleVerifier {
  if (!HEX64.test(cfg.auctioneerPk.toLowerCase())) throw new Error("MIDNIGHT_AUCTIONEER_PK must be 64 hex characters");
  return async (sale, lotName) => {
    if (!HEX64.test(sale.auctionId)) return { ok: false, reason: "Auction id is not a Midnight contract address" };
    const view = await read(sale.auctionId); // network errors propagate: chainTx reports "could not be reached"
    return checkSale(view, sale, lotName, cfg.auctioneerPk);
  };
}
