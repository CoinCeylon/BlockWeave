// Adds the wallet's witness to a transaction THIS server prepared and submits it. Not an open relay.
import { httpError, TxRequestError } from "@/lib/cardano/chainApi";
import { submitSigned } from "@/lib/cardano/chainTx";
import { getChainServer } from "@/lib/cardano/serverConfig";

export async function POST(req: Request) {
  let secret = "";
  try {
    const s = getChainServer();
    secret = s.secret;
    if (!s.tx) throw new TxRequestError(s.txError ?? "Wallet transactions are not available on this server.", 409);
    const body = (await req.json().catch(() => null)) as Record<string, any> | null;
    if (!body || typeof body !== "object") throw new TxRequestError("Send a JSON body.");
    const out = await submitSigned(s.tx.reader, s.tx.ctx, { unsignedTx: body.unsignedTx, witnessSet: body.witnessSet, token: body.token });
    s.api.invalidate(); // the chain is about to change: do not serve a cached list
    return Response.json(out);
  } catch (e) {
    const { status, error } = httpError(e, [secret]);
    return Response.json({ error }, { status });
  }
}
