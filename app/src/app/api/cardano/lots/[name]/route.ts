// One lot passport (LotWithHistory plus a `chain` integrity block). Read only.
import { httpError } from "@/lib/cardano/chainApi";
import { getChainApi } from "@/lib/cardano/serverConfig";

export async function GET(_req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  if (!/^[0-9a-f]{64}$/.test(name)) return Response.json({ error: "A lot name is 64 lowercase hex characters." }, { status: 400 });
  let secret = "";
  try {
    const c = getChainApi();
    secret = c.secret;
    const lot = await c.api.lot(name);
    if (!lot) return Response.json({ error: "No passport found for this lot on this deployment." }, { status: 404 });
    return Response.json(lot);
  } catch (e) {
    const { status, error } = httpError(e, [secret]);
    return Response.json({ error }, { status });
  }
}
