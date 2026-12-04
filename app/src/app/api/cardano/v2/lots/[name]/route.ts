// Schema v2: one lot (groups in wire form, history with verified payload status). Read only.
import { handlersV2 } from "@/lib/cardano/v2/serverV2";

export async function GET(_req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  return handlersV2.lot(name);
}
