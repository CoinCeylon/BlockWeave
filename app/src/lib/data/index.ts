// The ONE interface the UI talks to. Screens never call Mesh / Midnight.js
// directly. On 1 Dec, Person A implements `cardano.ts` and Person B
// implements `midnight.ts` behind these same functions, then we flip
// NEXT_PUBLIC_DATA_SOURCE=chain.

import type { AuctionState, LotWithHistory, Party, Sale } from "../types";
import { chainSource } from "./cardano";
import { mockSource } from "./mock";
import "./midnight"; // Person B: registers the Midnight auction when NEXT_PUBLIC_MIDNIGHT=service

export type NewLotInput = {
  region: string;
  grade: string;
  weightKg: number;
  harvestDate: number;
  note: string;
};

export interface TeaTrailSource {
  // Cardano passport
  listLots(): Promise<LotWithHistory[]>;
  getLot(lotName: string): Promise<LotWithHistory | null>;
  createLot(signer: Party, input: NewLotInput): Promise<LotWithHistory>;
  /** `opts.saleSource` only matters in chain mode, for the Sold step: where the sale came from (default demo-manual). */
  advanceLot(signer: Party, lotName: string, note: string, sale?: Sale, opts?: { saleSource?: "midnight" | "demo-manual" }): Promise<LotWithHistory>;

  // Midnight auction
  getAuction(lotName: string): Promise<AuctionState | null>;
  openAuction(signer: Party, lotName: string, reserveLkr: number): Promise<AuctionState>;
  placeBid(bidder: Party, lotName: string, amountLkr: number): Promise<AuctionState>;
  startReveal(signer: Party, lotName: string, startLkr: number): Promise<AuctionState>;
  lowerThreshold(signer: Party, lotName: string, stepLkr: number): Promise<AuctionState>;
}

/** NEXT_PUBLIC_DATA_SOURCE=chain reads real Cardano Preprod lots (read only for now); anything else is the mock. */
export const isChainMode = () => process.env.NEXT_PUBLIC_DATA_SOURCE === "chain";

export function getSource(): TeaTrailSource {
  return isChainMode() ? chainSource : mockSource;
}
