// Schema v2: pending, confirmed, or expired (past its TTL, so it can never be included).
import { handlersV2 } from "@/lib/cardano/v2/serverV2";

export async function GET(req: Request, ctx: { params: Promise<{ hash: string }> }) {
  const { hash } = await ctx.params;
  return handlersV2.status(req, hash);
}
