// npm run stage -- --lot <64 hex | random> [--to bidding|reveal|closed] [options]
//
// Gets an auction to a chosen point through the running bidder service (npm run service), so the slow
// Midnight steps (about a minute each) are done BEFORE the demo starts. Resumable: each run reads the
// auction's state and does only the steps still missing, so rerun it with the same --lot after any hiccup.
//
//   --to bidding   open + the demo bids are sealed      (on stage: start the reveal, lower, write Sold)
//   --to reveal    ... and the reveal has started       (on stage: lower until someone wins)
//   --to closed    ... and a winner has claimed          (for the video, or to rehearse the Sold step)
//
// Options: --reserve 1200  --bids 1300,1450,1380  --start 1600  --step 50  --url http://127.0.0.1:8787
// The bids go to "Bidder A/B/C (demo)" in order. Talks to the service only: no wallet or key here.

import { randomBytes } from 'node:crypto';
import { isMain } from './paths.js';

export type Phase = 'BIDDING' | 'REVEAL' | 'CLOSED';
export type Target = 'bidding' | 'reveal' | 'closed';

type AuctionState = {
  auctionId: string;
  lotName: string;
  phase: Phase;
  reservePriceLkr: number;
  bidCount: number;
  commitments: { bidder: string; commitment: string }[];
  thresholdLkr: number;
  winner: string | null;
  winningPriceLkr: number | null;
};

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type StageOptions = {
  lot: string;
  to: Target;
  reserve: number;
  bids: number[];
  start: number;
  step: number;
  url: string;
  fetch?: Fetch;
  pollMs?: number;
  log?: (line: string) => void;
};

export const DEMO_BIDDERS = [
  { id: 'buyer-a', name: 'Bidder A (demo)' },
  { id: 'buyer-b', name: 'Bidder B (demo)' },
  { id: 'buyer-c', name: 'Bidder C (demo)' },
  { id: 'buyer-d', name: 'Bidder D (demo)' },
  { id: 'buyer-e', name: 'Bidder E (demo)' },
];

const RANK: Record<Phase, number> = { BIDDING: 0, REVEAL: 1, CLOSED: 2 };
const WANT: Record<Target, number> = { bidding: 0, reveal: 1, closed: 2 };

export async function stageAuction(o: StageOptions): Promise<{ auction: AuctionState; names: Record<string, string>; steps: number }> {
  const f: Fetch = o.fetch ?? ((i, init) => fetch(i, init));
  const log = o.log ?? (() => {});
  const base = o.url.replace(/\/+$/, '');
  if (!/^[0-9a-f]{64}$/.test(o.lot)) throw new Error('--lot must be the 64-hex Cardano lot name (or "random")');
  if (o.bids.length === 0 || o.bids.length > DEMO_BIDDERS.length) throw new Error(`--bids needs 1 to ${DEMO_BIDDERS.length} amounts`);
  if (o.bids.some((b) => !Number.isInteger(b) || b < o.reserve)) throw new Error('every bid must be a whole number at or above the reserve');
  if (o.start < Math.max(...o.bids)) throw new Error('--start must be at or above the highest bid, or the reveal skips the auction');

  const json = async (res: Response) => {
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(body.error ?? `service error (HTTP ${res.status})`));
    return body;
  };
  const read = async () => {
    const b = await json(await f(`${base}/auction?lot=${o.lot}`));
    return { auction: (b.auction ?? null) as AuctionState | null, names: (b.bidderNames ?? {}) as Record<string, string> };
  };
  const job = async (label: string, path: string, payload: unknown) => {
    log(`… ${label}`);
    const t0 = Date.now();
    const { job: id } = await json(await f(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }));
    for (;;) {
      await new Promise((r) => setTimeout(r, o.pollMs ?? 3_000));
      const j = await json(await f(`${base}/job/${id}`));
      if (j.state === 'done') return log(`✓ ${label} (${Math.round((Date.now() - t0) / 1000)} s)`);
      if (j.state === 'failed') throw new Error(`${label}: ${String(j.error)}`);
    }
  };

  let steps = 0;
  for (;;) {
    const { auction: a, names } = await read();
    if (!a) {
      await job(`open the auction, reserve ${o.reserve}`, '/auction/open', { lot: o.lot, reserveLkr: o.reserve });
    } else if (RANK[a.phase] > WANT[o.to] || (a.phase === 'BIDDING' && o.to === 'bidding' && sealedAll(a, names, o.bids.length))) {
      return { auction: a, names, steps };
    } else if (a.phase === 'BIDDING') {
      const i = nextBidder(a, names, o.bids.length);
      if (i >= 0) await job(`sealed bid by ${DEMO_BIDDERS[i]!.name}`, '/auction/bid', { lot: o.lot, bidder: DEMO_BIDDERS[i], amountLkr: o.bids[i] });
      else await job(`start the reveal at ${o.start}`, '/auction/reveal', { lot: o.lot, startLkr: o.start });
    } else if (a.phase === 'REVEAL') {
      if (o.to === 'reveal') return { auction: a, names, steps };
      await job(`lower the price by ${o.step} (now ${a.thresholdLkr})`, '/auction/lower', { lot: o.lot, stepLkr: o.step });
    } else {
      return { auction: a, names, steps }; // CLOSED and the target is closed
    }
    steps++;
  }
}

/** Index of the first demo bidder (within the first n) whose sealed bid is not on chain yet, or -1. */
function nextBidder(a: AuctionState, names: Record<string, string>, n: number): number {
  const sealed = new Set(a.commitments.map((c) => names[c.bidder]).filter(Boolean));
  return DEMO_BIDDERS.slice(0, n).findIndex((b) => !sealed.has(b.name));
}
const sealedAll = (a: AuctionState, names: Record<string, string>, n: number) => nextBidder(a, names, n) < 0;

export function parseArgs(argv: string[]): StageOptions {
  const get = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const num = (k: string, d: number) => {
    const v = get(k);
    if (v === undefined) return d;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`--${k} must be a positive whole number`);
    return n;
  };
  const lotArg = (get('lot') ?? '').toLowerCase();
  if (!lotArg) throw new Error('usage: npm run stage -- --lot <64-hex lot name | random> [--to bidding|reveal|closed]');
  const to = (get('to') ?? 'bidding') as Target;
  if (!(to in WANT)) throw new Error('--to must be bidding, reveal or closed');
  const bids = (get('bids') ?? '1300,1450,1380').split(',').map((s) => Number(s.trim()));
  return {
    lot: lotArg === 'random' ? randomBytes(32).toString('hex') : lotArg,
    to,
    reserve: num('reserve', 1200),
    bids,
    start: num('start', 1600),
    step: num('step', 50),
    url: get('url') ?? process.env.MIDNIGHT_SERVICE_URL ?? 'http://127.0.0.1:8787',
  };
}

const short = (pk: string | null) => (pk ? `${pk.slice(0, 8)}…` : '-');

if (isMain(import.meta.url)) {
  (async () => {
    const o = parseArgs(process.argv.slice(2));
    console.log(`Lot ${o.lot}\nTarget: ${o.to}. Each Midnight step takes about a minute.\n`);
    const { auction: a, names, steps } = await stageAuction({ ...o, log: (l) => console.log(l) });
    console.log(`\n${steps === 0 ? 'Nothing to do: already there.' : `Done in ${steps} step(s).`}`);
    console.log('\nWhat the world sees (public state):');
    console.log(`  auction   ${a.auctionId}`);
    console.log(`  phase     ${a.phase}    reserve ${a.reservePriceLkr}    sealed bids ${a.bidCount}`);
    for (const c of a.commitments) console.log(`  bid       ${short(c.bidder)} → hash ${c.commitment.slice(0, 16)}…  (amount hidden)`);
    if (a.phase !== 'BIDDING') console.log(`  price     ${a.thresholdLkr}`);
    if (a.winner) console.log(`  winner    ${names[a.winner] ?? short(a.winner)} at ${a.winningPriceLkr} LKR/kg`);
    console.log(`\nOpen the Auction page on this lot to carry on (${o.to === 'closed' ? 'write the Sold step' : o.to === 'reveal' ? 'lower the price' : 'start the reveal'}).`);
  })().catch((e: unknown) => {
    console.error(`\n✗ ${e instanceof Error ? e.message : String(e)}`);
    console.error('  Is `npm run service` running? Rerun this command with the same --lot to carry on.');
    process.exit(1);
  });
}
