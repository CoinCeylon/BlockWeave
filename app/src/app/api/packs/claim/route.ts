// POST /api/packs/claim  { code }  ->  registers the pack to this browser if nobody has yet.
// Only an explicit tap on "Register this pack" calls this. There is deliberately no GET.
import { claimHandler } from "@/lib/packs/handlers";
import { claimLimiter, getPackDeps } from "@/lib/packs/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return claimHandler(req, { deps: getPackDeps(), limiter: claimLimiter });
}
