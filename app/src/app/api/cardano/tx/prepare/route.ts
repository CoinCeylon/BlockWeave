// Builds an UNSIGNED mint or checkpoint transaction for the connected wallet to sign. Nothing is submitted here.
import { httpError, TxRequestError } from "@/lib/cardano/chainApi";
import { prepareAdvance, prepareMint } from "@/lib/cardano/chainTx";
import { getChainServer } from "@/lib/cardano/serverConfig";

export async function POST(req: Request) {
  let secret = "";
  try {
    const s = getChainServer();
    secret = s.secret;
    if (!s.tx) throw new TxRequestError(s.txError ?? "Wallet transactions are not available on this server.", 409);
    const body = (await req.json().catch(() => null)) as Record<string, any> | null;
    if (!body || typeof body !== "object") throw new TxRequestError("Send a JSON body.");
    if (body.kind === "mint") return Response.json(await prepareMint(s.tx.reader, s.tx.ctx, { address: body.address, lot: body.lot }));
    if (body.kind === "advance") {
      const a = body.advance;
      if (!a || typeof a !== "object") throw new TxRequestError("Missing the checkpoint details.");
      return Response.json(await prepareAdvance(s.tx.reader, s.tx.ctx, { address: body.address, lotName: body.lotName, advance: { note: a.note, sale: a.sale ?? undefined, saleSource: a.saleSource } }));
    }
    throw new TxRequestError('kind must be "mint" or "advance".');
  } catch (e) {
    const { status, error } = httpError(e, [secret]);
    return Response.json({ error }, { status });
  }
}
