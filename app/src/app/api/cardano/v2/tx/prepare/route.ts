// Schema v2: builds an UNSIGNED mint or checkpoint for the connected wallet, and stores the public record first.
import { handlersV2 } from "@/lib/cardano/v2/serverV2";

export const POST = (req: Request) => handlersV2.prepare(req);
