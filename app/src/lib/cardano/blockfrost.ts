// Strict, read-only Blockfrost client for the dev scripts.
// Why not Mesh's BlockfrostProvider for reads? Its fetchAddressUTxOs ends in `catch { return [] }`,
// so a network error, bad key or rate limit looks like an EMPTY wallet. For a funding tool a false
// zero is dangerous, so here every non-2xx (except a plain 404 = unknown address/tx) throws.
// The project id is sent as a header and never appears in thrown messages.
import type { Protocol, UTxO } from "@meshsdk/core";

export const PREPROD_BASE = "https://cardano-preprod.blockfrost.io/api/v0";

export type FetchLike = (url: string, init: { headers: Record<string, string>; method?: string; body?: Uint8Array }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown>; text(): Promise<string> }>;

export type BlockfrostOptions = { projectId: string; baseUrl?: string; fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void>; retries?: number };

export class BlockfrostError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

type BfUtxo = { tx_hash: string; output_index: number; amount: { unit: string; quantity: string }[]; data_hash?: string | null; inline_datum?: string | null; reference_script_hash?: string | null };

export class StrictBlockfrost {
  private base: string;
  private f: FetchLike;
  private sleep: (ms: number) => Promise<void>;
  private retries: number;
  constructor(private o: BlockfrostOptions) {
    if (!o.projectId.startsWith("preprod")) throw new BlockfrostError("not a Preprod project id");
    this.base = o.baseUrl ?? PREPROD_BASE;
    this.f = o.fetchImpl ?? ((url, init) => fetch(url, init as unknown as RequestInit) as ReturnType<FetchLike>);
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.retries = o.retries ?? 3;
  }

  /** GET with bounded retries on 429/5xx/network errors. Returns null on 404. */
  private async get<T>(path: string): Promise<T | null> {
    let last = "";
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt) await this.sleep(500 * 2 ** (attempt - 1));
      try {
        const res = await this.f(`${this.base}${path}`, { headers: { project_id: this.o.projectId } });
        if (res.status === 404) return null;
        if (res.ok) return (await res.json()) as T;
        last = `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) throw new BlockfrostError(`Blockfrost request failed for ${path.split("?")[0]}: ${last}${res.status === 403 || res.status === 401 ? " (check BLOCKFROST_PROJECT_ID)" : ""}`, res.status);
      } catch (e) {
        if (e instanceof BlockfrostError) throw e;
        last = `network error (${(e as Error).message?.replace(this.o.projectId, "[redacted]") ?? "unknown"})`;
      }
    }
    throw new BlockfrostError(`Blockfrost request failed for ${path.split("?")[0]} after ${this.retries + 1} attempts: ${last}`);
  }

  /** All UTxOs at an address. Unknown/never-used address => []. Any other failure throws. */
  async addressUtxos(address: string): Promise<UTxO[]> {
    const out: UTxO[] = [];
    for (let page = 1; page < 200; page++) {
      const rows = await this.get<BfUtxo[]>(`/addresses/${address}/utxos?page=${page}&count=100`);
      if (rows === null || rows.length === 0) return out;
      for (const r of rows) {
        out.push({
          input: { txHash: r.tx_hash, outputIndex: r.output_index },
          output: {
            address,
            amount: r.amount.map((a) => ({ unit: a.unit, quantity: a.quantity })),
            dataHash: r.data_hash ?? undefined,
            plutusData: r.inline_datum ?? undefined,
            scriptHash: r.reference_script_hash ?? undefined,
          },
        });
      }
      if (rows.length < 100) return out;
    }
    throw new BlockfrostError("address has more than 20,000 UTxOs; refusing to continue");
  }

  /** null when the transaction is not (yet) on chain. */
  async txInfo(txHash: string): Promise<{ confirmed: true; block: string; fee: bigint } | null> {
    const r = await this.get<{ block?: string; fees?: string }>(`/txs/${txHash}`);
    if (!r || !r.block) return null;
    return { confirmed: true, block: r.block, fee: BigInt(r.fees ?? "0") };
  }

  // ---- D3 additions: asset, tx and chain-parameter reads + submission ------------------------

  /** Slot and height of the chain tip. Used to decide whether a transaction's TTL has passed. */
  async tip(): Promise<{ slot: number; height: number }> {
    const r = await this.get<{ slot?: number | null; height?: number | null }>("/blocks/latest");
    if (!r || typeof r.slot !== "number" || typeof r.height !== "number") throw new BlockfrostError("Blockfrost returned no chain tip");
    return { slot: r.slot, height: r.height };
  }

  /**
   * Current protocol parameters and Plutus cost models. Strict on purpose: Mesh silently falls
   * back to built-in (mainnet) cost models when this call fails, which produces a script-data-hash
   * mismatch at submission. Here anything missing or malformed throws.
   */
  async protocolParams(): Promise<{ epoch: number; params: Partial<Protocol>; costModels: number[][] }> {
    const r = await this.get<Record<string, any>>("/epochs/latest/parameters");
    if (!r) throw new BlockfrostError("Blockfrost returned no protocol parameters");
    const num = (k: string, ...alts: string[]): number => {
      for (const key of [k, ...alts]) {
        const v = r[key];
        if (v === null || v === undefined || v === "") continue;
        const n = Number(v);
        if (Number.isFinite(n)) return n;
      }
      throw new BlockfrostError(`Blockfrost protocol parameters are missing "${k}"`);
    };
    const str = (k: string): string => {
      const v = r[k];
      if (v === null || v === undefined || String(v) === "" || !/^\d+$/.test(String(v))) throw new BlockfrostError(`Blockfrost protocol parameters are missing "${k}"`);
      return String(v);
    };
    const raw = r.cost_models_raw as Record<string, unknown> | undefined;
    const model = (name: "PlutusV1" | "PlutusV2" | "PlutusV3", min: number): number[] => {
      const m = raw?.[name];
      if (!Array.isArray(m) || m.length < min || m.some((x) => typeof x !== "number" || !Number.isFinite(x)))
        throw new BlockfrostError(`Blockfrost cost model ${name} is missing or malformed`);
      return m as number[];
    };
    const costModels = [model("PlutusV1", 100), model("PlutusV2", 100), model("PlutusV3", 100)];
    const params: Partial<Protocol> = {
      epoch: num("epoch"),
      minFeeA: num("min_fee_a"),
      minFeeB: num("min_fee_b"),
      priceMem: num("price_mem"),
      priceStep: num("price_step"),
      coinsPerUtxoSize: num("coins_per_utxo_size", "coins_per_utxo_word"),
      maxTxSize: num("max_tx_size"),
      maxValSize: num("max_val_size"),
      collateralPercent: num("collateral_percent"),
      maxCollateralInputs: num("max_collateral_inputs"),
      maxTxExMem: str("max_tx_ex_mem"),
      maxTxExSteps: str("max_tx_ex_steps"),
    };
    return { epoch: params.epoch as number, params, costModels };
  }

  /** null when the asset has never been minted. */
  async assetInfo(unit: string): Promise<{ unit: string; policyId: string; quantity: bigint; mintOrBurnCount: number; initialMintTxHash: string } | null> {
    const r = await this.get<Record<string, any>>(`/assets/${unit}`);
    if (!r) return null;
    if (typeof r.policy_id !== "string" || r.quantity === undefined || typeof r.initial_mint_tx_hash !== "string")
      throw new BlockfrostError("Blockfrost returned an unexpected /assets response");
    return { unit: String(r.asset ?? unit), policyId: r.policy_id, quantity: BigInt(r.quantity), mintOrBurnCount: Number(r.mint_or_burn_count ?? 0), initialMintTxHash: r.initial_mint_tx_hash };
  }

  /** Every transaction that touched the asset, oldest first. [] when unknown. */
  async assetTransactions(unit: string): Promise<{ txHash: string; blockHeight: number; blockTime: number }[]> {
    const out: { txHash: string; blockHeight: number; blockTime: number }[] = [];
    for (let page = 1; page < 50; page++) {
      const rows = await this.get<Record<string, any>[]>(`/assets/${unit}/transactions?order=asc&page=${page}&count=100`);
      if (rows === null || rows.length === 0) return out;
      for (const r of rows) {
        if (typeof r.tx_hash !== "string") throw new BlockfrostError("Blockfrost returned an unexpected /assets/transactions row");
        out.push({ txHash: r.tx_hash, blockHeight: Number(r.block_height), blockTime: Number(r.block_time) });
      }
      if (rows.length < 100) return out;
    }
    throw new BlockfrostError("asset has too many transactions; refusing to continue");
  }

  /** UTxOs at `address` that hold `unit` (policy id + asset name hex). [] when none. */
  async addressUtxosWithAsset(address: string, unit: string): Promise<UTxO[]> {
    const out: UTxO[] = [];
    for (let page = 1; page < 50; page++) {
      const rows = await this.get<BfUtxo[]>(`/addresses/${address}/utxos/${unit}?page=${page}&count=100`);
      if (rows === null || rows.length === 0) return out;
      for (const r of rows)
        out.push({
          input: { txHash: r.tx_hash, outputIndex: r.output_index },
          output: { address, amount: r.amount.map((a) => ({ unit: a.unit, quantity: a.quantity })), dataHash: r.data_hash ?? undefined, plutusData: r.inline_datum ?? undefined },
        });
      if (rows.length < 100) return out;
    }
    throw new BlockfrostError("too many UTxOs hold this asset; refusing to continue");
  }

  /** Inputs and outputs (with inline datums) of a confirmed transaction. null when unknown. */
  async txUtxos(txHash: string): Promise<{
    inputs: { txHash: string; outputIndex: number; address: string; collateral: boolean }[];
    outputs: { outputIndex: number; address: string; amount: { unit: string; quantity: string }[]; inlineDatum: string | null; collateral: boolean }[];
  } | null> {
    const r = await this.get<Record<string, any>>(`/txs/${txHash}/utxos`);
    if (!r) return null;
    if (!Array.isArray(r.inputs) || !Array.isArray(r.outputs)) throw new BlockfrostError("Blockfrost returned an unexpected /txs/utxos response");
    return {
      inputs: r.inputs.map((i: any) => ({ txHash: String(i.tx_hash), outputIndex: Number(i.output_index), address: String(i.address), collateral: Boolean(i.collateral) })),
      outputs: r.outputs.map((o: any) => ({
        outputIndex: Number(o.output_index),
        address: String(o.address),
        amount: (o.amount as any[]).map((a) => ({ unit: String(a.unit), quantity: String(a.quantity) })),
        inlineDatum: typeof o.inline_datum === "string" ? o.inline_datum : null,
        collateral: Boolean(o.collateral),
      })),
    };
  }

  /** Block height, slot and validity of a confirmed transaction. null when not on chain. */
  async txDetail(txHash: string): Promise<{ block: string; blockHeight: number; slot: number; fee: bigint; validContract: boolean } | null> {
    const r = await this.get<Record<string, any>>(`/txs/${txHash}`);
    if (!r || !r.block) return null;
    return { block: String(r.block), blockHeight: Number(r.block_height), slot: Number(r.slot), fee: BigInt(r.fees ?? "0"), validContract: r.valid_contract !== false };
  }

  /**
   * Submits a signed transaction (hex CBOR). Resubmitting the identical bytes is idempotent, so
   * network errors and 5xx/429 are retried. A 4xx throws a BlockfrostError carrying Blockfrost's
   * own explanation (ledger error text), which is the only way to learn why a node refused it.
   */
  async submitTx(signedTxHex: string): Promise<string> {
    if (!/^([0-9a-f]{2})+$/i.test(signedTxHex)) throw new BlockfrostError("submitTx expects a hex transaction");
    const body = Uint8Array.from(Buffer.from(signedTxHex, "hex"));
    let last = "";
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt) await this.sleep(500 * 2 ** (attempt - 1));
      try {
        const res = await this.f(`${this.base}/tx/submit`, { method: "POST", headers: { project_id: this.o.projectId, "Content-Type": "application/cbor" }, body });
        if (res.ok) {
          const id = await res.json();
          if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw new BlockfrostError("Blockfrost accepted the transaction but returned an unexpected id");
          return id;
        }
        const text = ((await res.text().catch(() => "")) || "").replace(this.o.projectId, "[redacted]").slice(0, 2000);
        last = `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) throw new BlockfrostError(`Transaction rejected (${last}): ${text}`, res.status);
      } catch (e) {
        if (e instanceof BlockfrostError) throw e;
        last = `network error (${(e as Error).message?.replace(this.o.projectId, "[redacted]") ?? "unknown"})`;
      }
    }
    throw new BlockfrostError(`Submitting the transaction failed after ${this.retries + 1} attempts: ${last}. It may still have been accepted; check with --recover before trying again.`);
  }
}
