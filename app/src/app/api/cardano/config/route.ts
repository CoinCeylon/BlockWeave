// Public chain config for the UI (policy, script address, registered parties). Read only. No secrets.
import { httpError } from "@/lib/cardano/chainApi";
import { getChainApi } from "@/lib/cardano/serverConfig";

export async function GET() {
  try {
    return Response.json(getChainApi().api.config());
  } catch (e) {
    const { status, error } = httpError(e);
    return Response.json({ error }, { status });
  }
}
