// Server side only. Prepares UNSIGNED mint / checkpoint transactions for a browser wallet (CIP-30) to sign,
// and submits the result once the wallet has returned its witness.
//
// Why on the server: the compiled contract (plutus.json), the Blockfrost key and the script evaluator stay
// out of the browser bundle. The wallet only ever sees an unsigned transaction and signs it; the browser
// holds no key material of ours, and this server holds none of the user's.
//
// Safety model:
//  * The wallet's address decides the role. The role must be the one the registry requires for the step
//    (estate mints; the next stage's role signs a checkpoint), otherwise nothing is built.
//  * Every built transaction is re-read after serialisation (assertMintTxSafe / assertAdvanceTxSafe) and was
//    already accepted by the real validator during evaluation.
//  * /submit is not an open relay: it only accepts a transaction this server prepared (an HMAC token bound
//    to the transaction hash, keyed by a server secret), only adds a witness for the required signer, and
//    only forwards it if the wallet's key hash is the one the transaction requires.
import { createHmac, timingSafeEqual } from "node:crypto";
import { deserializeAddress, resolveTxHash, type IEvaluator, type UTxO } from "@meshsdk/core";
import { Address, Ed25519PublicKey, TransactionWitnessSet, HexBlob, addVKeyWitnessSetToTransaction, deserializeTx } from "@meshsdk/core-cst";
import { buildAdvanceTx, nextStageOf, readLotUtxo, roleForStage, type AdvanceInput, type BuiltAdvance, type CheckpointRole } from "./advanceTx";
import { ADA, buildMintTx, isPureAda, type BuiltMint } from "./mintTx";
import { ROLES, type RoleName } from "./script";
import { assessPrep, CHECKPOINT_PREP, ESTATE_PREP, type PrepPolicy } from "./utxoPrep";
import { TxRequestError } from "./chainApi";
import type { StrictBlockfrost } from "./blockfrost";
import type { NewLotInput } from "../data";
import type { Sale, Stage } from "../types";
import { HandoffError, manualSale, saleProblems, type SaleSource, type SaleVerifier } from "./saleHandoff";

export { TxRequestError };

export type TxReader = Pick<StrictBlockfrost, "addressUtxos" | "addressUtxosWithAsset" | "protocolParams" | "tip" | "txDetail" | "submitTx">;

export type TxContext = {
  policyId: string;
  scriptAddress: string;
  appliedCode: string;
  roleKeys: Record<RoleName, string>;
  evaluator: IEvaluator;
  /** server-only secret that keys the submit token (never sent to the browser) */
  secret: string;
  /**
   * Confirms a sale against the Midnight ledger (Person B's module, set by getChainServer() when
   * MIDNIGHT_AUCTIONEER_PK is configured). Without it only demo-manual sales (labelled on chain) are
   * accepted, never an unverified "midnight" one.
   */
  saleVerifier?: SaleVerifier;
};

export type PreparedTx = {
  kind: "mint" | "advance";
  txHash: string;
  unsignedTx: string;
  /** hand this back to /submit with the wallet's witness */
  token: string;
  role: RoleName;
  lotName: string;
  ttlSlot: number;
  /** the stage the lot will be in once this confirms */
  toStage: Stage;
  feeLovelace: string;
  lockedLovelace: string;
  /** for a Sold checkpoint: where the sale came from (labelled on chain when demo-manual) */
  saleSource?: SaleSource;
  /** what the user is about to sign, in words */
  summary: string[];
};

export type TxStatus = { state: "pending" | "confirmed" | "expired"; validContract?: boolean; block?: string };

const HEX64 = /^[0-9a-f]{64}$/;
const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;
const fmtAda = (l: bigint) => `${(Number(l) / 1e6).toFixed(2)} tADA`;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// ---- wallet identity -------------------------------------------------------

/** Parses a Preprod payment address and returns its payment key hash and the role the registry gives it (or null). */
export function identify(input: unknown, roleKeys: Record<RoleName, string>): { address: string; pkh: string; role: RoleName | null } {
  // CIP-30 wallets hand out addresses as hex; accept that and bech32
  let address = input;
  if (typeof input === "string" && /^[0-9a-f]{58,200}$/i.test(input)) {
    try { address = Address.fromString(input.toLowerCase() as any)?.toBech32(); } catch { /* falls through to the format error below */ }
  }
  if (typeof address !== "string" || !/^addr_test1[0-9a-z]{20,200}$/.test(address)) throw new TxRequestError("The wallet address is not a Preprod address (addr_test1…). Switch the wallet to the Preprod network.");
  let pkh: string;
  try { pkh = deserializeAddress(address).pubKeyHash; } catch { throw new TxRequestError("The wallet address could not be read."); }
  if (!pkh) throw new TxRequestError("The wallet address has no payment key (a script address cannot sign).");
  const role = ROLES.find((r) => roleKeys[r] === pkh) ?? null;
  return { address, pkh, role };
}

// ---- submit token ----------------------------------------------------------

export const signToken = (secret: string, txHash: string): string => createHmac("sha256", secret).update(`teatrail-tx-v1:${txHash}`).digest("hex");

function tokenOk(secret: string, txHash: string, token: unknown): boolean {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return false;
  const want = Buffer.from(signToken(secret, txHash), "hex");
  const got = Buffer.from(token, "hex");
  return want.length === got.length && timingSafeEqual(want, got);
}

// ---- wallet UTxO shape -----------------------------------------------------

export function shape(utxos: UTxO[], policy: PrepPolicy, who: string): { collateral: UTxO; spend: UTxO; spendable: UTxO[] } {
  const prep = assessPrep(utxos, policy);
  if (prep.status === "split")
    throw new TxRequestError(
      `Your ${who} wallet has no separate collateral UTxO. A script transaction needs a small pure-ADA UTxO (${Number(policy.collateralLovelace / ADA)} tADA) set aside as collateral. ` +
        `In Lace, turn on collateral (Settings → Collateral), or send yourself ${Number(policy.collateralLovelace / ADA)} tADA in a separate transaction, then try again.`,
      409,
    );
  if (prep.status === "blocked") throw new TxRequestError(`Your ${who} wallet is not ready: ${prep.reason}`, 409);
  const spendable = utxos.filter((u) => isPureAda(u) && ref(u) !== ref(prep.collateral));
  return { collateral: prep.collateral, spend: prep.spend, spendable };
}

// ---- prepare ---------------------------------------------------------------

export async function prepareMint(reader: TxReader, ctx: TxContext, req: { address: unknown; lot: NewLotInput }, nowMs = Date.now()): Promise<PreparedTx> {
  const w = identify(req.address, ctx.roleKeys);
  if (w.role !== "estate") throw new TxRequestError(w.role ? `This wallet is the ${w.role}. Only the estate wallet can mint a lot.` : "This wallet is not the registered estate wallet, so it cannot mint a lot.", 409);
  const lot = req.lot;
  if (!lot || typeof lot.region !== "string" || typeof lot.grade !== "string" || typeof lot.note !== "string" || !Number.isFinite(lot.weightKg) || !Number.isFinite(lot.harvestDate))
    throw new TxRequestError("The lot needs a region, grade, weight, harvest date and note.");

  const utxos = await reader.addressUtxos(w.address);
  const { collateral, spend, spendable } = shape(utxos, ESTATE_PREP, "estate");
  const { params, costModels } = await reader.protocolParams(); // strict: never falls back to default cost models

  let built: BuiltMint;
  try {
    built = await buildMintTx({
      appliedCode: ctx.appliedCode, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, estateAddress: w.address, estatePkh: w.pkh,
      seed: spend, collateral, spendable: spendable.filter((u) => ref(u) !== ref(spend)), lot: { region: lot.region, grade: lot.grade, weightKg: lot.weightKg, harvestDate: lot.harvestDate, note: lot.note },
      evaluator: ctx.evaluator, costModels, protocol: params, coinsPerUtxoByte: BigInt(params.coinsPerUtxoSize ?? 4310), nowMs,
    });
  } catch (e) {
    throw new TxRequestError(`Could not build the mint: ${(e as Error).message}`, 422);
  }
  const d = built.datum;
  return {
    kind: "mint", txHash: built.txHash, unsignedTx: built.unsignedTx, token: signToken(ctx.secret, built.txHash), role: "estate", lotName: built.lotName,
    ttlSlot: built.ttlSlot, toStage: "Harvested", feeLovelace: built.fee.toString(), lockedLovelace: built.lockedLovelace.toString(),
    summary: [
      `Mint lot ${built.lotName.slice(0, 12)}…: ${d.region} · ${d.grade} · ${d.weightKg} kg, harvested ${iso(d.harvestDate)}`,
      `Locks the passport NFT and ${fmtAda(built.lockedLovelace)} at the LotTracker script`,
      `Network fee ${fmtAda(built.fee)}`,
    ],
  };
}

export async function prepareAdvance(reader: TxReader, ctx: TxContext, req: { address: unknown; lotName: unknown; advance: AdvanceInput & { saleSource?: SaleSource } }, nowMs = Date.now()): Promise<PreparedTx> {
  const w = identify(req.address, ctx.roleKeys);
  if (typeof req.lotName !== "string" || !HEX64.test(req.lotName)) throw new TxRequestError("A lot name is 64 lowercase hex characters.");

  const holders = await reader.addressUtxosWithAsset(ctx.scriptAddress, ctx.policyId + req.lotName);
  if (holders.length === 0) throw new TxRequestError("No passport found for this lot on this deployment.", 409);
  if (holders.length > 1) throw new TxRequestError(`${holders.length} UTxOs hold this lot's NFT; refusing to continue.`, 409);
  const lot: UTxO = holders[0];
  let current;
  try { current = readLotUtxo(lot, ctx.policyId, ctx.scriptAddress); } catch (e) { throw new TxRequestError((e as Error).message, 422); }
  const to = nextStageOf(current.datum.stage);
  if (!to) throw new TxRequestError(`This lot is already ${current.datum.stage}; nothing can follow it.`, 409);
  const needed = roleForStage(to);
  if (w.role !== needed)
    throw new TxRequestError(`Moving ${current.datum.stage} → ${to} must be signed by the ${needed}. ${w.role ? `This wallet is the ${w.role}.` : "This wallet is not a registered role."}`, 409);
  const role = needed as CheckpointRole;

  // Sold: decide where the sale comes from BEFORE building, so an unverified sale can never look verified
  let advance: AdvanceInput = { note: req.advance.note, sale: req.advance.sale };
  let saleSource: SaleSource | undefined;
  if (to === "Sold") {
    const sale = req.advance.sale;
    if (!sale || typeof sale !== "object") throw new TxRequestError("The Sold step needs a sale: winner, price and auction id.", 400);
    saleSource = req.advance.saleSource === "midnight" ? "midnight" : "demo-manual";
    if (saleSource === "midnight") {
      if (!ctx.saleVerifier) throw new TxRequestError("The Midnight auction is not connected to this server, so a Midnight result cannot be verified. Use the manual (demo) sale instead.", 409);
      const bad = saleProblems(sale as Sale);
      if (bad.length) throw new TxRequestError(`The sale cannot be recorded: ${bad.join("; ")}.`, 422);
      let v;
      try { v = await ctx.saleVerifier(sale as Sale, req.lotName); } catch { throw new TxRequestError("The Midnight ledger could not be reached to verify the sale. Nothing was built.", 409); }
      if (!v.ok) throw new TxRequestError(`Midnight does not confirm this sale: ${v.reason}`, 409);
    } else {
      try { advance = { note: req.advance.note, sale: manualSale(sale as Sale) }; } catch (e) {
        if (e instanceof HandoffError) throw new TxRequestError(`The sale cannot be recorded: ${e.reasons.join("; ")}.`, 422);
        throw e;
      }
    }
  } else if (req.advance.sale) {
    throw new TxRequestError(`A sale can only be recorded at the Sold step, not when moving to ${to}.`, 422);
  }

  const utxos = await reader.addressUtxos(w.address);
  const { collateral, spendable } = shape(utxos, CHECKPOINT_PREP, role);
  if (spendable.length === 0) throw new TxRequestError(`Your ${role} wallet has no pure-ADA UTxO to pay the fee.`, 409);
  const { params, costModels } = await reader.protocolParams();

  let built: BuiltAdvance;
  try {
    built = await buildAdvanceTx({
      appliedCode: ctx.appliedCode, policyId: ctx.policyId, scriptAddress: ctx.scriptAddress, role, roleAddress: w.address, rolePkh: w.pkh,
      lot, collateral, spendable, advance, evaluator: ctx.evaluator, costModels, protocol: params, coinsPerUtxoByte: BigInt(params.coinsPerUtxoSize ?? 4310), nowMs,
    });
  } catch (e) {
    throw new TxRequestError(`Could not build the checkpoint: ${(e as Error).message}`, 422);
  }
  return {
    kind: "advance", txHash: built.txHash, unsignedTx: built.unsignedTx, token: signToken(ctx.secret, built.txHash), role, lotName: built.lotName,
    ttlSlot: built.ttlSlot, toStage: built.toStage, saleSource, feeLovelace: built.fee.toString(), lockedLovelace: built.lockedLovelace.toString(),
    summary: [
      `Record checkpoint ${built.fromStage} → ${built.toStage} on lot ${built.lotName.slice(0, 12)}…, signed by the ${role}`,
      ...(built.datum.sale ? [`Sale recorded: ${built.datum.sale.winner}, LKR ${built.datum.sale.priceLkr}, auction ${built.datum.sale.auctionId}`] : []),
      ...(saleSource === "demo-manual" ? ["DEMO-MANUAL sale: typed by hand, not verified against Midnight. The label is stored on chain."] : []),
      ...(saleSource === "midnight" ? ["Verified against the Midnight ledger."] : []),
      ...(built.datum.note ? [`Note: "${built.datum.note}"`] : []),
      `Network fee ${fmtAda(built.fee)}`,
    ],
  };
}

// ---- submit ----------------------------------------------------------------

const hexOf = (h: any): string => String(typeof h === "string" ? h : typeof h?.toCore === "function" ? h.toCore() : h.value?.()).toLowerCase();

/** Key hashes of the vkey witnesses in a CIP-30 witness set. */
export function witnessKeyHashes(witnessSetHex: string): string[] {
  const ws: any = TransactionWitnessSet.fromCbor(HexBlob(witnessSetHex));
  const set = ws.vkeys();
  const list: any[] = set ? Array.from(set.values()) : [];
  return list.map((w) => Ed25519PublicKey.fromHex(w.vkey()).hash().hex().toLowerCase());
}

export async function submitSigned(reader: Pick<TxReader, "submitTx">, ctx: Pick<TxContext, "secret">, req: { unsignedTx: unknown; witnessSet: unknown; token: unknown }): Promise<{ txHash: string }> {
  const hex = /^([0-9a-f]{2})+$/i;
  if (typeof req.unsignedTx !== "string" || !hex.test(req.unsignedTx) || typeof req.witnessSet !== "string" || !hex.test(req.witnessSet))
    throw new TxRequestError("Expected the unsigned transaction and the wallet's witness set as hex.");
  let txHash: string;
  try { txHash = resolveTxHash(req.unsignedTx); } catch { throw new TxRequestError("The transaction could not be read."); }
  if (!tokenOk(ctx.secret, txHash, req.token)) throw new TxRequestError("This server did not prepare that transaction, so it will not submit it.", 409);

  const rs: any = (deserializeTx(req.unsignedTx).body() as any).requiredSigners();
  const required = (rs == null ? [] : Array.from(rs.values ? rs.values() : rs)).map(hexOf);
  if (required.length !== 1) throw new TxRequestError("The transaction does not name exactly one required signer.", 422);
  let signers: string[];
  try { signers = witnessKeyHashes(req.witnessSet); } catch { throw new TxRequestError("The wallet's signature could not be read."); }
  if (!signers.includes(required[0])) throw new TxRequestError("The wallet signed with a different key than this step requires. Switch to the right wallet account and try again.", 409);

  let signed: string;
  try { signed = addVKeyWitnessSetToTransaction(req.unsignedTx, req.witnessSet); } catch { throw new TxRequestError("The wallet's signature could not be added to the transaction."); }
  if (resolveTxHash(signed) !== txHash) throw new TxRequestError("Adding the signature changed the transaction id; refusing to submit.", 422);

  const id = await reader.submitTx(signed);
  if (id !== txHash) throw new TxRequestError(`The network returned ${id}, expected ${txHash}.`, 422);
  return { txHash };
}

// ---- status ----------------------------------------------------------------

/** "expired" is only reported once the chain tip has passed the transaction's TTL, i.e. when it can never be included. */
export async function txStatus(reader: Pick<TxReader, "txDetail" | "tip">, txHash: string, ttlSlot: number): Promise<TxStatus> {
  if (!HEX64.test(txHash)) throw new TxRequestError("A transaction id is 64 hex characters.");
  const d = await reader.txDetail(txHash);
  if (d) return { state: "confirmed", validContract: d.validContract, block: d.block };
  if (!Number.isSafeInteger(ttlSlot) || ttlSlot <= 0) return { state: "pending" };
  const tip = await reader.tip();
  return { state: tip.slot >= ttlSlot ? "expired" : "pending" };
}
