// Schema v2: connects the server-side Midnight SaleVerifier (src/lib/midnight/saleVerifier.ts, Person B) to the v2
// Sold checkpoint. It does NOT duplicate the Midnight checks: it converts a v2 sale into the v1 sale shape and hands
// it to the same verifier, so there is one set of rules (auction closed, run by TeaTrail's auctioneer key, for this
// lot, same winner, same price) for both schemas.
//
// Mapping (the assumptions are the v1 ones; they are listed in docs/SCHEMA-V2-MVP.md for Person B to confirm):
//   winnerId                      -> winner        (the Midnight bidder id)
//   midnightAuctionId             -> auctionId     (the auction contract address, 64 hex)
//   winningPriceMinorPerKg / 100  -> priceLkr      (whole LKR per kg; a Midnight auction records whole rupees)
// The v2 sale also carries a quantity and a total that Midnight does not know. The total is fixed by the contract's
// formula from price and quantity, so nothing about them is left unchecked.
import type { Sale } from "../../types";
import type { SaleVerifier } from "../saleHandoff";
import type { SaleVerifierV2 } from "./chainTx";
import type { SaleV2 } from "./types";

const CENTS_PER_LKR = 100n;

/** The v1-shaped sale for a v2 Midnight sale, or the reason it cannot be checked against Midnight. */
export function midnightSaleOf(s: SaleV2): { ok: true; sale: Sale } | { ok: false; reason: string } {
  if (s.source !== "midnight") return { ok: false, reason: "Only a sale with source midnight can be checked against Midnight" };
  if (!s.midnightAuctionId) return { ok: false, reason: "A Midnight sale needs the Midnight auction id" };
  if (s.winningPriceMinorPerKg <= 0n) return { ok: false, reason: "The winning price must be positive" };
  if (s.winningPriceMinorPerKg % CENTS_PER_LKR !== 0n)
    return { ok: false, reason: "A Midnight auction records whole rupees per kg, so the price must be a whole number of rupees (no cents)" };
  const lkr = s.winningPriceMinorPerKg / CENTS_PER_LKR;
  if (lkr > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, reason: "The price is too large to compare with the Midnight auction" };
  return { ok: true, sale: { winner: s.winnerId, priceLkr: Number(lkr), auctionId: s.midnightAuctionId } };
}

/** Wraps the Midnight SaleVerifier for v2. Network errors propagate (the route reports "could not be reached"). */
export function adaptSaleVerifier(verify: SaleVerifier): SaleVerifierV2 {
  return async (sale, lotName) => {
    const mapped = midnightSaleOf(sale);
    if (!mapped.ok) return mapped;
    return verify(mapped.sale, lotName);
  };
}
