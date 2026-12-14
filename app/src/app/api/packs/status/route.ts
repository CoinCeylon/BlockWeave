// POST /api/packs/status  { code }  ->  what state the pack is in. Read only: never registers anything.
import { statusHandler } from "@/lib/packs/handlers";
import { getPackDeps, statusLimiter } from "@/lib/packs/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return statusHandler(req, { deps: getPackDeps(), limiter: statusLimiter });
}
