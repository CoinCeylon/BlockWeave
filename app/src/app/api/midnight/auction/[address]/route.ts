// SPIKE: read a sealed auction's public state on the server (no wallet). GET /api/midnight/auction/<address>
import { indexerAuctionReader } from "@/lib/midnight/saleVerifier";

export const runtime = "nodejs";

const PREVIEW = {
  indexer: "https://indexer.preview.midnight.network/api/v4/graphql",
  indexerWS: "wss://indexer.preview.midnight.network/api/v4/graphql/ws",
};

export async function GET(_req: Request, ctx: { params: Promise<{ address: string }> }) {
  const { address } = await ctx.params;
  if (!/^[0-9a-f]{64}$/.test(address)) return Response.json({ error: "not a contract address" }, { status: 400 });
  try {
    const view = await indexerAuctionReader({
      indexer: process.env.MIDNIGHT_INDEXER ?? PREVIEW.indexer,
      indexerWS: process.env.MIDNIGHT_INDEXER_WS ?? PREVIEW.indexerWS,
    })(address);
    if (!view) return Response.json({ error: "not found" }, { status: 404 });
    return Response.json({ address, ...view, winningPrice: Number(view.winningPrice) });
  } catch (e) {
    return Response.json({ error: String((e as Error)?.message ?? e) }, { status: 502 });
  }
}
