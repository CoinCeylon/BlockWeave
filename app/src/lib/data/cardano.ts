// The Cardano data source. Reads come from the server routes under /api/cardano, which read the chain with the
// Blockfrost key kept on the server (see src/lib/cardano/lotView.ts). Writes (create lot, advance a checkpoint)
// go through the connected CIP-30 wallet: the server builds the transaction, the wallet signs it, the server
// submits it (see src/lib/cardano/chainWrite.ts). The Midnight half is delegated to the provider registered in ./auction.ts (none yet).
import type { LotWithHistory } from "../types";
import type { PublicChainConfig } from "../cardano/chainApi";
import { advanceWithWallet, mintWithWallet, type WriteDeps } from "../cardano/chainWrite";
import { currentAddressHex, signWithWallet } from "../cardano/browserWallet";
import { setTxProgress, writePending } from "../txProgress";
import { getAuctionProvider } from "./auction";
import type { TeaTrailSource } from "./index";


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

async function postJson<T>(url: string, body: unknown): Promise<T> {
  let res: Response;
  try { res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" }); }
  catch { throw new Error("Could not reach the TeaTrail server."); }
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `The server refused the request (HTTP ${res.status}).`);
  return out;
}

export const writeDeps = (): WriteDeps => ({
  addressHex: currentAddressHex,
  sign: signWithWallet,
  post: postJson,
  get: async <T,>(url: string) => {
    const { status, body } = await getJson<T>(url);
    if (status !== 200) throw new Error(body.error ?? `HTTP ${status}`);
    return body;
  },
  getLot: (name) => chainSource.getLot(name),
  progress: setTxProgress,
  savePending: writePending,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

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

  createLot: (signer, input) => mintWithWallet(writeDeps(), signer, input),
  advanceLot: (signer, lotName, note, sale, opts) => advanceWithWallet(writeDeps(), signer, lotName, note, sale, opts?.saleSource),

  // Midnight: delegated to whatever provider is registered (none yet: see ./auction.ts)
  getAuction: (lotName) => getAuctionProvider().getAuction(lotName),
  openAuction: (signer, lotName, reserve) => getAuctionProvider().openAuction(signer, lotName, reserve),
  placeBid: (bidder, lotName, amount) => getAuctionProvider().placeBid(bidder, lotName, amount),
  startReveal: (signer, lotName, start) => getAuctionProvider().startReveal(signer, lotName, start),
  lowerThreshold: (signer, lotName, step) => getAuctionProvider().lowerThreshold(signer, lotName, step),
};
