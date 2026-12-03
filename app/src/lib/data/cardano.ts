// The Cardano data source (read only for now). Lots come from the server routes under /api/cardano, which
// read the chain with the Blockfrost key kept on the server (see src/lib/cardano/lotView.ts).
//
// Writes (create lot, advance a checkpoint) need a connected wallet and are NOT available in this mode yet:
// they refuse with a clear message. Use the CLI (`npm run cardano:mint`, `cardano:advance`) to write.
// The Midnight auction half of the interface is not connected here either.
import type { AuctionState, LotWithHistory } from "../types";
import type { PublicChainConfig } from "../cardano/chainApi";
import type { TeaTrailSource } from "./index";

const READ_ONLY = "Chain mode is read only for now: wallet signing is not built yet. Record this step with the CLI (npm run cardano:mint / cardano:advance) and it will appear here.";
const NO_AUCTION = "The Midnight auction is not connected in chain mode yet.";

async function getJson<T>(url: string): Promise<{ status: number; body: T & { error?: string } }> {
  let res: Response;
  try { res = await fetch(url, { cache: "no-store" }); } catch { throw new Error("Could not reach the TeaTrail server to read the chain."); }
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { status: res.status, body };
}

export async function fetchChainConfig(): Promise<PublicChainConfig> {
  const { status, body } = await getJson<PublicChainConfig>("/api/cardano/config");
  if (status !== 200) throw new Error(body.error ?? `Chain config request failed (HTTP ${status}).`);
  return body;
}

export const chainSource: TeaTrailSource = {
  async listLots() {
    const { status, body } = await getJson<{ lots: LotWithHistory[] }>("/api/cardano/lots");
    if (status !== 200) throw new Error(body.error ?? `Reading lots failed (HTTP ${status}).`);
    return body.lots;
  },

  async getLot(lotName) {
    if (!/^[0-9a-f]{64}$/.test(lotName)) return null;
    const { status, body } = await getJson<LotWithHistory>(`/api/cardano/lots/${lotName}`);
    if (status === 404) return null;
    if (status !== 200) throw new Error(body.error ?? `Reading the lot failed (HTTP ${status}).`);
    return body;
  },

  async createLot() { throw new Error(READ_ONLY); },
  async advanceLot() { throw new Error(READ_ONLY); },

  async getAuction(): Promise<AuctionState | null> { return null; },
  async openAuction() { throw new Error(NO_AUCTION); },
  async placeBid() { throw new Error(NO_AUCTION); },
  async startReveal() { throw new Error(NO_AUCTION); },
  async lowerThreshold() { throw new Error(NO_AUCTION); },
};
