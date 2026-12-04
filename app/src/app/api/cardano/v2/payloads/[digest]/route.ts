// Schema v2: a stored PUBLIC checkpoint envelope by its digest. Read only.
import { handlersV2 } from "@/lib/cardano/v2/serverV2";

export async function GET(_req: Request, ctx: { params: Promise<{ digest: string }> }) {
  const { digest } = await ctx.params;
  return handlersV2.payload(digest);
}
