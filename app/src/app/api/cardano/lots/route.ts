// Every lot passport on the deployment, read from Cardano (see src/lib/cardano/lotView.ts). Read only.
import { httpError } from "@/lib/cardano/chainApi";
import { getChainApi } from "@/lib/cardano/serverConfig";

export async function GET() {
  let secret = "";
  try {
    const c = getChainApi();
    secret = c.secret;
    return Response.json(await c.api.lots());
  } catch (e) {
    const { status, error } = httpError(e, [secret]);
    return Response.json({ error }, { status });
  }
}
