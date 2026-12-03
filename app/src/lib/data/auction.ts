// The seam where Person B's Midnight module plugs into chain mode. Until it is registered, the five auction
// calls refuse with a clear message and `getAuction` is null, so the UI offers the labelled demo-manual sale.
//
//   import { setAuctionProvider } from "@/lib/data/auction";
//   setAuctionProvider({ getAuction, openAuction, placeBid, startReveal, lowerThreshold });   // from midnight.ts
//
// The server must ALSO be given a SaleVerifier (src/lib/cardano/saleHandoff.ts) that checks a closed auction
// against the Midnight ledger; without it the server refuses to write a sale as "midnight".
import type { TeaTrailSource } from "./index";

export type AuctionProvider = Pick<TeaTrailSource, "getAuction" | "openAuction" | "placeBid" | "startReveal" | "lowerThreshold">;

const NOT_CONNECTED = "The Midnight auction is not connected in chain mode yet.";

export const notConnectedAuction: AuctionProvider = {
  async getAuction() { return null; },
  async openAuction() { throw new Error(NOT_CONNECTED); },
  async placeBid() { throw new Error(NOT_CONNECTED); },
  async startReveal() { throw new Error(NOT_CONNECTED); },
  async lowerThreshold() { throw new Error(NOT_CONNECTED); },
};

let current: AuctionProvider = notConnectedAuction;
export const getAuctionProvider = (): AuctionProvider => current;
export const setAuctionProvider = (p: AuctionProvider) => { current = p; };
export const auctionConnected = (): boolean => current !== notConnectedAuction;
