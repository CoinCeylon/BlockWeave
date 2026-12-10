// Forwards the Auction page's calls to the bidder service on this laptop (contracts/midnight: npm run service).
// Only the service's own routes pass; its address stays on the server (MIDNIGHT_SERVICE_URL).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SERVICE = () => (process.env.MIDNIGHT_SERVICE_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POSTS = new Set(["auction/open", "auction/bid", "auction/reveal", "auction/lower"]);

type Ctx = { params: Promise<{ path: string[] }> };

async function forward(url: string, init?: RequestInit): Promise<Response> {
  try {
    const res = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(30_000) });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
  } catch {
    return Response.json({ error: "The Midnight bidder service is not running on this laptop (npm run service in contracts/midnight)." }, { status: 503 });
  }
}

export async function GET(req: Request, ctx: Ctx) {
  const p = (await ctx.params).path.join("/");
  if (p === "health") return forward(`${SERVICE()}/health`);
  if (p === "auction") {
    const lot = new URL(req.url).searchParams.get("lot") ?? "";
    return forward(`${SERVICE()}/auction?lot=${encodeURIComponent(lot)}`);
  }
  const m = /^job\/(.+)$/.exec(p);
  if (m && UUID.test(m[1]!)) return forward(`${SERVICE()}/job/${m[1]}`);
  return Response.json({ error: "Not found" }, { status: 404 });
}

export async function POST(req: Request, ctx: Ctx) {
  const p = (await ctx.params).path.join("/");
  if (!POSTS.has(p)) return Response.json({ error: "Not found" }, { status: 404 });
  const body = await req.text();
  if (body.length > 4096) return Response.json({ error: "Request too large" }, { status: 413 });
  return forward(`${SERVICE()}/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body });
}
