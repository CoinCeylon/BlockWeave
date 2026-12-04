// Schema v2: adds the wallet's witness to a transaction THIS server prepared and submits it. Not an open relay.
import { handlersV2 } from "@/lib/cardano/v2/serverV2";

export const POST = (req: Request) => handlersV2.submit(req);
