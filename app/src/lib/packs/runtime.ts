// Wires the pack service for the running server (one set of objects per process).
import { createRateLimiter } from "./rateLimit";
import { createLotSource, type ChainLotReader } from "./lotSource";
import { FilePackStore } from "./store";
import { isLiveChain, packsDir } from "./paths";
import type { PackDeps } from "./service";

let deps: PackDeps | null = null;

async function chainReader(): Promise<ChainLotReader> {
  // loaded only in live-chain mode, so the mock/specimen build never touches Cardano code or the Blockfrost key
  const { getChainServer, loadServerChainConfig } = await import("../cardano/serverConfig");
  const policyId = loadServerChainConfig().policyId;
  const { api } = getChainServer();
  return { policyId, lot: (name) => api.lot(name) };
}

export function getPackDeps(): PackDeps {
  if (!deps) {
    deps = {
      store: new FilePackStore(packsDir()),
      lots: createLotSource({ liveChain: isLiveChain(), chain: chainReader }),
      now: Date.now,
    };
  }
  return deps;
}

// Per client per minute: 30 status looks and 8 claim attempts. Guessing a 150-bit code is hopeless anyway; this stops hammering.
export const statusLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });
export const claimLimiter = createRateLimiter({ limit: 8, windowMs: 60_000 });
