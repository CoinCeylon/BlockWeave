// D8: the handoff from the Midnight auction to the Cardano passport's Sold checkpoint.
//
// Pure (no network, no Mesh), so it runs in the browser, on the server and in the CLI.
//
// Two ways a sale reaches the chain, and the chain can always tell them apart:
//   * "midnight"    - the winner and price come from a CLOSED Midnight auction AND a server-side verifier
//                     (Person B's module, not built yet) confirmed them against the Midnight ledger.
//   * "demo-manual" - typed by hand. The auction id is stored as `demo-manual:<id>`, so the label is permanent
//                     and visible on chain and on the lot page. The datum schema is unchanged: the label rides
//                     in the existing free-text `auction_id` field.
import type { AuctionState, Sale } from "../types";

export type SaleSource = "midnight" | "demo-manual";

export const MANUAL_PREFIX = "demo-manual:";
/** the datum's byte limit for a party / auction id (mirrors advanceTx ADVANCE_LIMITS.maxPartyBytes) */
export const MAX_FIELD_BYTES = 64;

const bytes = (s: string) => new TextEncoder().encode(s).length;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export class HandoffError extends Error {
  constructor(readonly reasons: string[]) { super(reasons.join("; ")); }
}

export const isManualSale = (s: Pick<Sale, "auctionId"> | null | undefined): boolean => !!s && s.auctionId.startsWith(MANUAL_PREFIX);

/** Reasons a sale cannot be written as the Sold checkpoint. Empty means it is acceptable. */
export function saleProblems(s: Sale): string[] {
  const why: string[] = [];
  const text = (name: string, v: unknown) => {
    if (typeof v !== "string" || v.trim().length === 0) { why.push(`${name} must not be empty`); return; }
    if (bytes(v) > MAX_FIELD_BYTES) why.push(`${name} is ${bytes(v)} bytes; the limit is ${MAX_FIELD_BYTES}`);
    if (CONTROL.test(v)) why.push(`${name} contains control characters`);
  };
  text("winner", s.winner);
  text("auction id", s.auctionId);
  if (!Number.isSafeInteger(s.priceLkr) || s.priceLkr <= 0) why.push("the price must be a positive whole number of LKR");
  return why;
}

/** Adds the demo-manual label to an auction id (idempotent: an id that already carries it is left alone). */
export function manualAuctionId(id: string): string {
  const bare = id.trim();
  return bare.startsWith(MANUAL_PREFIX) ? bare : `${MANUAL_PREFIX}${bare}`;
}

/** A hand-typed sale, labelled. Throws HandoffError listing everything wrong. */
export function manualSale(input: Sale): Sale {
  const bare = String(input.auctionId ?? "").trim();
  const sale: Sale = { winner: input.winner?.trim?.() ?? input.winner, priceLkr: input.priceLkr, auctionId: manualAuctionId(bare) };
  const why = saleProblems(sale);
  // the label alone is not a reference: the id the person typed must not be empty
  if (bare === "" || bare === MANUAL_PREFIX) why.push("the reference must not be empty");
  if (why.length) throw new HandoffError(why);
  return sale;
}

/**
 * The sale to record from a Midnight auction. Refuses anything that is not a finished sale of THIS lot:
 * the auction must be CLOSED with a winner and a price, belong to the lot, and the lot must be Brokered.
 * This is the browser-side gate; the server still verifies the result against Midnight before writing it.
 */
export function saleFromAuction(auction: AuctionState, lot: { lotName: string; stage: string }): Sale {
  const why: string[] = [];
  if (lot.stage !== "Brokered") why.push(`the lot is ${lot.stage}; a sale can only follow Brokered`);
  if (auction.lotName !== lot.lotName) why.push("this auction belongs to a different lot");
  if (auction.phase !== "CLOSED") why.push(`the auction is ${auction.phase}, not CLOSED`);
  if (!auction.winner) why.push("the auction has no winner");
  if (auction.winningPriceLkr == null) why.push("the auction has no winning price");
  if (why.length) throw new HandoffError(why);
  if (isManualSale({ auctionId: auction.auctionId })) throw new HandoffError(["a Midnight auction id must not carry the demo-manual label"]);
  const sale: Sale = { winner: auction.winner!, priceLkr: auction.winningPriceLkr!, auctionId: auction.auctionId };
  const bad = saleProblems(sale);
  if (bad.length) throw new HandoffError(bad);
  return sale;
}

/** Server-side check against the Midnight ledger. Person B's module provides it; until then there is none. */
export type SaleVerifier = (sale: Sale, lotName: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
