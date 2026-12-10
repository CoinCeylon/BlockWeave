// Schema v2, server side only: reads the v2 deployment (TEATRAIL_DEPLOYMENT_V2, default preprod-v2-dev), proves the
// compiled v2 blueprint reproduces it, and builds the v2 server (strict Blockfrost reads, the payload store, the
// transaction context). Wallet transactions are only enabled when that proof passes; otherwise `writable` is false
// and every write route answers with the reason.
//
// The public payload store is a folder: TEATRAIL_PAYLOAD_DIR, else <repo>/.data/payloads/<deployment>. It is
// content addressed and holds only PUBLIC checkpoint records. Where it lives in production is a team decision.
import path from "node:path";
import { createHash } from "node:crypto";
import { BlockfrostProvider } from "@meshsdk/core";
import { StrictBlockfrost } from "../blockfrost";
import { ChainConfigError } from "../chainApi";
import { V2_TARGET, loadServerChainConfig, loadSigningMaterial, midnightSaleVerifier } from "../serverConfig";
import { createChainApiV2, createHandlersV2, type ServerV2 } from "./apiV2";
import { FilePayloadStore } from "./payloadStoreFile";
import { adaptSaleVerifier } from "./saleVerifierV2";
import type { SaleVerifierV2 } from "./chainTx";

let singleton: ServerV2 | null = null;

/**
 * The Midnight sale verifier for v2: the same one v1 uses (turned on by MIDNIGHT_AUCTIONEER_PK), adapted to v2 sales.
 * Without it the server refuses "midnight" sales and the demo-manual sale is the only option.
 */
export function v2SaleVerifier(env: Record<string, string | undefined> = process.env): SaleVerifierV2 | undefined {
  const v1 = midnightSaleVerifier(env);
  return v1 ? adaptSaleVerifier(v1) : undefined;
}

/** One server (and one cache) per process. Config problems throw ChainConfigError and are retried on the next request. */
export function getServerV2(): ServerV2 {
  if (singleton) return singleton;
  const cfg = loadServerChainConfig(process.env, process.cwd(), V2_TARGET);
  const reader = new StrictBlockfrost({ projectId: cfg.blockfrostProjectId });
  const dir = process.env.TEATRAIL_PAYLOAD_DIR?.trim() || path.join(cfg.repoRoot, ".data", "payloads", cfg.deploymentName);
  const store = new FilePayloadStore(dir);

  let tx: ServerV2["tx"] = null;
  let txError: string | null = null;
  try {
    const { appliedCode } = loadSigningMaterial(cfg);
    tx = {
      reader,
      ctx: {
        policyId: cfg.policyId, scriptAddress: cfg.scriptAddress, appliedCode, roleKeys: cfg.roles,
        evaluator: new BlockfrostProvider(cfg.blockfrostProjectId), // script evaluation only; reads go through the strict client
        secret: createHash("sha256").update(`teatrail-submit-v2:${cfg.blockfrostProjectId}`).digest("hex"),
        store,
        saleVerifierV2: v2SaleVerifier(),
      },
    };
  } catch (e) {
    txError = e instanceof ChainConfigError ? e.message : "Wallet transactions are not available on this server.";
  }

  singleton = {
    secret: cfg.blockfrostProjectId,
    api: createChainApiV2({ reader, ctx: { policyId: cfg.policyId, scriptAddress: cfg.scriptAddress, roleKeys: cfg.roles }, store, writable: tx !== null, writeError: txError }),
    tx,
    txError,
  };
  return singleton;
}

/** The handlers the Next route files call. */
export const handlersV2 = createHandlersV2(getServerV2);
