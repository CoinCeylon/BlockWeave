// Is a submitted transaction pending, confirmed, or expired (past its TTL, so it can never be included)?
import { httpError, TxRequestError } from "@/lib/cardano/chainApi";
import { txStatus } from "@/lib/cardano/chainTx";
import { getChainServer } from "@/lib/cardano/serverConfig";

export async function GET(req: Request, ctx: { params: Promise<{ hash: string }> }) {
  const { hash } = await ctx.params;
  let secret = "";
  try {
    const s = getChainServer();
    secret = s.secret;
    if (!s.tx) throw new TxRequestError(s.txError ?? "Wallet transactions are not available on this server.", 409);
    const ttl = Number(new URL(req.url).searchParams.get("ttl") ?? "0");
    const st = await txStatus(s.tx.reader, hash, ttl);
    if (st.state === "confirmed") s.api.invalidate();
    return Response.json(st);
  } catch (e) {
    const { status, error } = httpError(e, [secret]);
    return Response.json({ error }, { status });
  }
}
