// Schema v2: which registered role (if any) does a wallet address play?
import { handlersV2 } from "@/lib/cardano/v2/serverV2";

export const POST = (req: Request) => handlersV2.wallet(req);
