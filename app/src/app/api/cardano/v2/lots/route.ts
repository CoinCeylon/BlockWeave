// Schema v2: every lot with its verified history. Read only.
import { handlersV2 } from "@/lib/cardano/v2/serverV2";

export const GET = () => handlersV2.lots();
