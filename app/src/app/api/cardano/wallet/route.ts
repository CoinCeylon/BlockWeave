// Which registered role (if any) does a wallet address play? Lets the UI explain a wrong wallet before anything is built.
import { httpError, TxRequestError } from "@/lib/cardano/chainApi";
import { identify } from "@/lib/cardano/chainTx";
import { getChainServer } from "@/lib/cardano/serverConfig";

export async function POST(req: Request) {
  let secret = "";
  try {
    const s = getChainServer();
    secret = s.secret;
    const body = (await req.json().catch(() => null)) as Record<string, any> | null;
    if (!body || typeof body !== "object") throw new TxRequestError("Send a JSON body.");
    const roleKeys = Object.fromEntries(s.api.config().parties.map((p) => [p.role, p.id])) as Parameters<typeof identify>[1];
    const w = identify(body.address, roleKeys);
    return Response.json({ address: w.address, pkh: w.pkh, role: w.role });
  } catch (e) {
    const { status, error } = httpError(e, [secret]);
    return Response.json({ error }, { status });
  }
}
