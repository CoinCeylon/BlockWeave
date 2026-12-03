// The auction logic behind the bidder service (npm run service), independent of the network.
//
// It speaks the app's AuctionProvider language (app/src/lib/data/auction.ts): getAuction, openAuction,
// placeBid, startReveal, lowerThreshold. The contract needs a few things that interface leaves out, so
// they happen here, exactly as the mock data source does them:
//   - claimWin:   after the reveal starts and after every lowered threshold, the highest held sealed bid
//                 that is >= the threshold claims (each bidder's client would do this on its own)
//   - closeNoSale: when the threshold reaches the reserve and nobody can claim, the auctioneer closes
//   - lowerThreshold takes a STEP in the app; the contract takes the new PRICE: threshold - step,
//                 never below the reserve
//   - getAuction(lotName): Midnight can't look an auction up by lot, so the records (cli/deployments/)
//                 map lot -> newest auction address
//
// One auctioneer identity for every auction (derived from the wallet seed by the caller), so the app's
// SaleVerifier can check `auctioneer == MIDNIGHT_AUCTIONEER_PK`.
//
// Trust model of Plan B (say it in the pitch): this service holds every demo bidder's secret key and bid
// amount. The chain only ever sees hashes and the winner, but the service sees all bids.

import { CompactTypeBytes, CompactTypeVector, convertBigintToBytes, persistentHash } from '@midnight-ntwrk/compact-runtime';
import { newParty, withBid, type AuctionPrivateState } from '../src/witnesses.js';

export type PhaseName = 'BIDDING' | 'REVEAL' | 'CLOSED';

/** The auction's public ledger, as the compiled `ledger()` decodes it. */
export type LedgerView = {
  phase: PhaseName;
  auctioneer: Uint8Array;
  lotId: Uint8Array;
  reservePrice: bigint;
  commitments: Iterable<[Uint8Array, Uint8Array]>;
  bidCount: bigint;
  threshold: bigint;
  winner: Uint8Array;
  winningPrice: bigint;
};

export type Circuit = 'placeBid' | 'startReveal' | 'lowerThreshold' | 'claimWin' | 'closeNoSale';

/** What the service needs from Midnight. Real: Midnight.js (service.ts). Tests: the local simulator. */
export interface AuctionBackend {
  /** Deploys a new auction; the auctioneer's private state is stored under id 'auctioneer'. Returns the address. */
  deploy(lotId: Uint8Array, reserve: bigint, auctioneer: AuctionPrivateState): Promise<string>;
  /** Proves and submits one circuit call as the party whose private state is stored under `privateStateId`. */
  call(address: string, privateStateId: string, circuit: Circuit, args?: bigint[]): Promise<void>;
  /** Current public ledger, or null if no contract lives there (yet). */
  read(address: string): Promise<LedgerView | null>;
  getPrivate(address: string, id: string): Promise<AuctionPrivateState | null>;
  setPrivate(address: string, id: string, state: AuctionPrivateState): Promise<void>;
}

/** Public facts about one auction, kept in cli/deployments/<address>.json. No bid amounts, no keys. */
export type AuctionRecord = {
  network: string;
  address: string;
  lotId: string;
  reserve: number;
  deployedAt: string;
  /** bidder pk (hex) -> { id the app knows them by, display name } */
  bidders?: Record<string, { id: string; name: string }>;
  result?: unknown;
};

export interface RecordStore {
  list(): AuctionRecord[];
  save(r: AuctionRecord): void;
}

/** Same shape as app/src/lib/types.ts AuctionState (KEEP IN SYNC). */
export type AuctionState = {
  auctionId: string;
  lotName: string;
  phase: PhaseName;
  reservePriceLkr: number;
  bidCount: number;
  commitments: { bidder: string; commitment: string }[];
  thresholdLkr: number;
  winner: string | null;
  winningPriceLkr: number | null;
};

export class AuctionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const PK_PREFIX = new Uint8Array(32);
PK_PREFIX.set(new TextEncoder().encode('teatrail:pk:'));
const PK_TYPE = new CompactTypeVector(2, new CompactTypeBytes(32));

/** The contract's publicKey(sk): persistentHash([pad(32, "teatrail:pk:"), sk]). */
export function publicKeyOf(sk: Uint8Array): string {
  return hex(persistentHash(PK_TYPE, [PK_PREFIX, sk]));
}

export function toAuctionState(address: string, l: LedgerView): AuctionState {
  const sold = l.phase === 'CLOSED' && l.winningPrice > 0n;
  return {
    auctionId: address,
    lotName: hex(l.lotId),
    phase: l.phase,
    reservePriceLkr: Number(l.reservePrice),
    bidCount: Number(l.bidCount),
    commitments: [...l.commitments].map(([pk, c]) => ({ bidder: hex(pk), commitment: hex(c) })),
    thresholdLkr: Number(l.threshold),
    winner: sold ? hex(l.winner) : null,
    winningPriceLkr: sold ? Number(l.winningPrice) : null,
  };
}

const lkr = (n: unknown, what: string): bigint => {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) throw new AuctionError(`${what} must be a positive whole number of LKR per kg`);
  return BigInt(n);
};
const lotHex = (lotName: unknown): string => {
  const s = String(lotName ?? '').toLowerCase();
  if (!HEX64.test(s)) throw new AuctionError('The lot name must be the 64-hex Cardano NFT asset name');
  return s;
};
const bidderKey = (id: string) => `bidder:${id}`;

export type ServiceOptions = {
  network: string;
  /** the one auctioneer identity for every auction */
  auctioneer: AuctionPrivateState;
  /** how long to wait for the indexer to show a submitted call (ms) */
  settleTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

export class AuctionService {
  readonly auctioneerPk: string;
  constructor(
    private readonly backend: AuctionBackend,
    private readonly records: RecordStore,
    private readonly opts: ServiceOptions,
  ) {
    this.auctioneerPk = publicKeyOf(opts.auctioneer.secretKey);
  }

  /** Newest auction for this lot on this network, or null. */
  private recordFor(lot: string): AuctionRecord | null {
    const mine = this.records.list().filter((r) => r.network === this.opts.network && r.lotId.toLowerCase() === lot);
    mine.sort((a, b) => a.deployedAt.localeCompare(b.deployedAt));
    return mine.at(-1) ?? null;
  }

  private async ledgerOf(rec: AuctionRecord): Promise<LedgerView> {
    const l = await this.backend.read(rec.address);
    if (!l) throw new AuctionError('The auction was deployed but the indexer does not show it yet. Try again in a minute.', 503);
    return l;
  }

  /** Waits until the indexer shows the effect of a call we just submitted. */
  private async settle(rec: AuctionRecord, done: (l: LedgerView) => boolean): Promise<LedgerView> {
    const deadline = Date.now() + (this.opts.settleTimeoutMs ?? 120_000);
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (;;) {
      const l = await this.backend.read(rec.address);
      if (l && done(l)) return l;
      if (Date.now() > deadline) throw new AuctionError('Submitted, but the indexer has not caught up yet. Refresh in a minute.', 503);
      await sleep(2_000);
    }
  }

  async getAuction(lotName: string): Promise<AuctionState | null> {
    const rec = this.recordFor(lotHex(lotName));
    if (!rec) return null;
    const l = await this.backend.read(rec.address);
    return l ? toAuctionState(rec.address, l) : null;
  }

  async openAuction(lotName: string, reserveLkr: number): Promise<AuctionState> {
    const lot = lotHex(lotName);
    const reserve = lkr(reserveLkr, 'The reserve price');
    const prev = this.recordFor(lot);
    if (prev) {
      const l = await this.ledgerOf(prev);
      if (l.phase !== 'CLOSED') throw new AuctionError('This lot already has an open auction.', 409);
      if (l.winningPrice > 0n) throw new AuctionError('This lot was already sold at auction.', 409);
    }
    const address = await this.backend.deploy(Uint8Array.from(Buffer.from(lot, 'hex')), reserve, this.opts.auctioneer);
    const rec: AuctionRecord = { network: this.opts.network, address, lotId: lot, reserve: Number(reserve), deployedAt: new Date().toISOString(), bidders: {} };
    this.records.save(rec);
    return toAuctionState(address, await this.settle(rec, () => true));
  }

  async placeBid(bidder: { id: string; name: string }, lotName: string, amountLkr: number): Promise<AuctionState> {
    const lot = lotHex(lotName);
    const amount = lkr(amountLkr, 'The bid');
    if (!bidder?.id || !/^[\w:.-]{1,64}$/.test(bidder.id)) throw new AuctionError('Unknown bidder');
    const rec = this.recordFor(lot);
    if (!rec) throw new AuctionError('No auction for this lot yet.', 404);
    const before = await this.ledgerOf(rec);
    if (before.phase !== 'BIDDING') throw new AuctionError('Bidding is closed.', 409);
    if (amount < before.reservePrice) throw new AuctionError('Bid below reserve: the zero-knowledge check would fail, so nothing was sent.');

    const id = bidderKey(bidder.id);
    const state = withBid((await this.backend.getPrivate(rec.address, id)) ?? newParty(), amount);
    await this.backend.setPrivate(rec.address, id, state);
    const pk = publicKeyOf(state.secretKey);
    rec.bidders = { ...(rec.bidders ?? {}), [pk]: { id: bidder.id, name: String(bidder.name ?? bidder.id).slice(0, 64) } };
    this.records.save(rec);

    await this.backend.call(rec.address, id, 'placeBid');
    // a replaced bid changes the commitment, not the count
    const expected = hex(persistentHashOfCommitment(state, pk));
    return toAuctionState(rec.address, await this.settle(rec, (l) => [...l.commitments].some(([k, c]) => hex(k) === pk && hex(c) === expected)));
  }

  async startReveal(lotName: string, startLkr: number): Promise<AuctionState> {
    const lot = lotHex(lotName);
    const start = lkr(startLkr, 'The starting price');
    const rec = this.recordFor(lot);
    if (!rec) throw new AuctionError('No auction for this lot yet.', 404);
    const l = await this.ledgerOf(rec);
    if (l.phase !== 'BIDDING') throw new AuctionError('Not in the bidding phase.', 409);
    if (start < l.reservePrice) throw new AuctionError('The starting price must be at least the reserve.');
    await this.backend.call(rec.address, 'auctioneer', 'startReveal', [start]);
    const after = await this.settle(rec, (x) => x.phase !== 'BIDDING');
    return toAuctionState(rec.address, await this.claimOrClose(rec, after));
  }

  async lowerThreshold(lotName: string, stepLkr: number): Promise<AuctionState> {
    const lot = lotHex(lotName);
    const step = lkr(stepLkr, 'The step');
    const rec = this.recordFor(lot);
    if (!rec) throw new AuctionError('No auction for this lot yet.', 404);
    const l = await this.ledgerOf(rec);
    if (l.phase !== 'REVEAL') throw new AuctionError('Not in the reveal phase.', 409);
    if (l.threshold <= l.reservePrice) return toAuctionState(rec.address, await this.claimOrClose(rec, l));
    const price = l.threshold - step > l.reservePrice ? l.threshold - step : l.reservePrice;
    await this.backend.call(rec.address, 'auctioneer', 'lowerThreshold', [price]);
    const after = await this.settle(rec, (x) => x.phase !== 'REVEAL' || x.threshold === price);
    return toAuctionState(rec.address, await this.claimOrClose(rec, after));
  }

  /** Every held bidder checks its own sealed bid against the public threshold; the highest claims. */
  private async claimOrClose(rec: AuctionRecord, l: LedgerView): Promise<LedgerView> {
    if (l.phase !== 'REVEAL') return l;
    let best: { id: string; amount: bigint } | null = null;
    for (const { id } of Object.values(rec.bidders ?? {})) {
      const s = await this.backend.getPrivate(rec.address, bidderKey(id));
      if (s && s.bidAmount >= l.threshold && (!best || s.bidAmount > best.amount)) best = { id, amount: s.bidAmount };
    }
    if (best) {
      await this.backend.call(rec.address, bidderKey(best.id), 'claimWin');
      const done = await this.settle(rec, (x) => x.phase === 'CLOSED');
      rec.result = { winnerPk: hex(done.winner), winningPrice: Number(done.winningPrice) };
      this.records.save(rec);
      return done;
    }
    if (l.threshold <= l.reservePrice) {
      await this.backend.call(rec.address, 'auctioneer', 'closeNoSale');
      return this.settle(rec, (x) => x.phase === 'CLOSED');
    }
    return l;
  }

  /** pk -> display name for every bidder this service placed, so the app can show "Bidder B (demo)". */
  bidderNames(lotName: string): Record<string, string> {
    const rec = this.recordFor(lotHex(lotName));
    return Object.fromEntries(Object.entries(rec?.bidders ?? {}).map(([pk, b]) => [pk, b.name]));
  }
}

const COMMIT_TYPE = new CompactTypeVector(3, new CompactTypeBytes(32));
/** The contract's commitBid(amount, salt, pk) = persistentHash([amount as Bytes<32>, salt, pk]). */
function persistentHashOfCommitment(s: AuctionPrivateState, pkHex: string): Uint8Array {
  const amount = convertBigintToBytes(32, s.bidAmount, 'commitBid'); // same cast as the compiled contract
  return persistentHash(COMMIT_TYPE, [amount, s.bidSalt, Uint8Array.from(Buffer.from(pkHex, 'hex'))]);
}
