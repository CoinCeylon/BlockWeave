// Person B's Midnight module for chain mode. Registers the AuctionProvider (src/lib/data/auction.ts) when
// NEXT_PUBLIC_MIDNIGHT=service, so the Auction page runs real sealed-bid auctions on Midnight Preview.
//
// Path: browser -> /api/midnight/service/* (this app's server) -> the bidder service on the demo laptop
// (contracts/midnight: `npm run service`), which holds the wallet, proves and submits. Lace can't pay
// Midnight fees yet (lace#2274), so the browser never talks to Midnight itself.
//
// Each write takes about a minute (proof + block). The service answers with a job id; this module polls it
// and resolves with the new AuctionState, like the mock does.
//
// Not on the interface but done by the service, exactly like the mock: the highest sealed bid claims
// automatically when the threshold reaches it, and the auctioneer closes with no sale at the reserve.
import type { AuctionState, Party } from "../types";
import { setAuctionProvider, type AuctionProvider } from "./auction";

export const midnightEnabled = () => process.env.NEXT_PUBLIC_MIDNIGHT === "service";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export type MidnightClientOptions = { base?: string; fetch?: Fetch; pollMs?: number; timeoutMs?: number };

const names = new Map<string, string>();
/** Display name for a Midnight bidder key the service placed ("Bidder B (demo)"), else a short key. */
export const midnightName = (pk: string): string => names.get(pk) ?? (/^[0-9a-f]{64}$/.test(pk) ? `${pk.slice(0, 6)}…` : pk);

export function midnightAuction(opts: MidnightClientOptions = {}): AuctionProvider {
  const base = opts.base ?? "/api/midnight/service";
  const f: Fetch = opts.fetch ?? ((i, init) => fetch(i, init));
  const pollMs = opts.pollMs ?? 2_000;
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;

  const json = async (res: Response) => {
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(body.error ?? `Midnight service error (HTTP ${res.status})`));
    return body;
  };

  const job = async (path: string, payload: unknown): Promise<AuctionState> => {
    const { job: id } = await json(await f(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await new Promise((r) => setTimeout(r, pollMs));
      const j = await json(await f(`${base}/job/${id}`, { cache: "no-store" }));
      if (j.state === "done") return j.result as AuctionState;
      if (j.state === "failed") throw new Error(String(j.error ?? "The Midnight step failed."));
      if (Date.now() > deadline) throw new Error("Midnight is taking longer than usual. Refresh the auction in a minute.");
    }
  };

  const auctioneerOnly = (p: Party, what: string) => {
    if (p.role !== "auctioneer") throw new Error(`Only the auctioneer can ${what}.`);
  };

  return {
    async getAuction(lotName) {
      const body = await json(await f(`${base}/auction?lot=${encodeURIComponent(lotName)}`, { cache: "no-store" }));
      for (const [pk, n] of Object.entries((body.bidderNames ?? {}) as Record<string, string>)) names.set(pk, n);
      return (body.auction as AuctionState | null) ?? null;
    },
    async openAuction(signer, lotName, reserveLkr) {
      auctioneerOnly(signer, "open an auction");
      return job("/auction/open", { lot: lotName, reserveLkr });
    },
    async placeBid(bidder, lotName, amountLkr) {
      if (bidder.role === "auctioneer") throw new Error("The auctioneer can't bid.");
      return job("/auction/bid", { lot: lotName, bidder: { id: bidder.id, name: bidder.name }, amountLkr });
    },
    async startReveal(signer, lotName, startLkr) {
      auctioneerOnly(signer, "start the reveal");
      return job("/auction/reveal", { lot: lotName, startLkr });
    },
    async lowerThreshold(signer, lotName, stepLkr) {
      auctioneerOnly(signer, "lower the threshold");
      return job("/auction/lower", { lot: lotName, stepLkr });
    },
  };
}

if (midnightEnabled()) setAuctionProvider(midnightAuction());
