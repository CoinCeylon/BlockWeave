// An AuctionBackend on the local simulator: the real compiled circuits, an in-memory ledger, no network.
// Lets the bidder service's logic (cli/auction-service-core.ts) be tested end to end offline.
import { randomBytes } from 'node:crypto';
import { createCircuitContext, createConstructorContext } from '@midnight-ntwrk/compact-runtime';
import { Contract, ledger, Phase } from '../managed/sealed_auction/contract/index.js';
import { witnesses, type AuctionPrivateState } from '../src/witnesses.js';
import type { AuctionBackend, AuctionRecord, LedgerView, PhaseName, RecordStore } from '../cli/auction-service-core.js';

const COIN_PK = '0'.repeat(64);

type Deployed = { state: any; privates: Map<string, AuctionPrivateState> };

export class SimBackend implements AuctionBackend {
  readonly contracts = new Map<string, Deployed>();
  readonly calls: { address: string; who: string; circuit: string; args: bigint[] }[] = [];
  private contract = new Contract(witnesses);
  /** set to make the next read() return null (indexer lag) this many times */
  lagReads = 0;

  async deploy(lotId: Uint8Array, reserve: bigint, auctioneer: AuctionPrivateState) {
    const init = await this.contract.initialState(createConstructorContext(auctioneer, COIN_PK) as any, lotId, reserve);
    const address = randomBytes(32).toString('hex');
    this.contracts.set(address, { state: init.currentContractState.data, privates: new Map([['auctioneer', auctioneer]]) });
    return address;
  }

  async call(address: string, who: string, circuit: string, args: bigint[] = []) {
    const d = this.contracts.get(address);
    if (!d) throw new Error('no contract');
    const ps = d.privates.get(who);
    if (!ps) throw new Error(`no private state ${who}`);
    const ctx = createCircuitContext({ circuitId: circuit, contractAddress: address, coinPublicKeyOrZswapState: COIN_PK, contractState: d.state, privateState: ps } as any);
    const res = await (this.contract.circuits as any)[circuit](ctx, ...args);
    d.state = res.context.callContext.currentQueryContext.state;
    this.calls.push({ address, who, circuit, args });
  }

  async read(address: string): Promise<LedgerView | null> {
    if (this.lagReads > 0) {
      this.lagReads--;
      return null;
    }
    const d = this.contracts.get(address);
    if (!d) return null;
    const l = ledger(d.state);
    return { ...l, phase: Phase[l.phase] as PhaseName, commitments: [...l.commitments] };
  }

  async getPrivate(address: string, id: string) {
    return this.contracts.get(address)?.privates.get(id) ?? null;
  }

  async setPrivate(address: string, id: string, state: AuctionPrivateState) {
    this.contracts.get(address)!.privates.set(id, state);
  }
}

export class MemoryRecords implements RecordStore {
  readonly items = new Map<string, AuctionRecord>();
  list() {
    return [...this.items.values()].map((r) => structuredClone(r));
  }
  save(r: AuctionRecord) {
    this.items.set(r.address, structuredClone(r));
  }
}
