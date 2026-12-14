// Where "is this lot Exported?" comes from.
//
//  * chain packs: the server asks Cardano (the same read-only lot view the passport page uses) and requires stage
//    Exported AND a history that checks out AND the same deployment (policy id) the pack was made for.
//  * specimen (mock) packs: mock lots live only inside each browser, so the server cannot see them. A specimen pack
//    carries a labelled demo stage chosen when it was generated. Specimen packs are accepted only by a server that is
//    NOT in live-chain mode, so a live deployment can never be fooled by one, and every screen labels them as specimens.
//
// If the answer cannot be obtained (Cardano unreachable, no chain configured) this THROWS: the caller refuses and
// nothing is claimed. It never guesses "Exported".
import type { LotCheck, LotSource } from "./service";
import type { PackRecord } from "./store";

export type ChainLotReader = {
  policyId: string;
  lot(lotName: string): Promise<{ stage: string; chain: { historyOk: boolean } } | null>;
};

export class LotSourceError extends Error {}

export function createLotSource(opts: { liveChain: boolean; chain: () => Promise<ChainLotReader> }): LotSource {
  return {
    async check(pack: PackRecord): Promise<LotCheck> {
      if (pack.source === "mock") {
        if (opts.liveChain) return { exported: false, reason: "This is a specimen pack (demo data), and this server is reading the real chain, so it cannot be registered here." };
        return pack.mockStage === "Exported"
          ? { exported: true }
          : { exported: false, reason: "This specimen lot has not been exported yet in the demo data." };
      }
      if (!opts.liveChain) throw new LotSourceError("This server is not connected to Cardano, so it cannot confirm the lot's journey.");
      const chain = await opts.chain();
      if (pack.policyId !== chain.policyId) return { exported: false, reason: "This pack belongs to a different deployment than this server reads." };
      const lot = await chain.lot(pack.lotName);
      if (!lot) return { exported: false, reason: "The lot behind this pack was not found on the chain this server reads." };
      if (!lot.chain.historyOk) return { exported: false, reason: "The lot's history does not check out, so packs cannot be registered." };
      if (lot.stage !== "Exported") return { exported: false, reason: "The lot has not been exported yet. Packs can be registered once it has." };
      return { exported: true };
    },
  };
}
