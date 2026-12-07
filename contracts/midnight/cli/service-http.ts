// HTTP front of the bidder service. Listens on 127.0.0.1 only; the Next.js app reaches it through its own
// server route (app/src/app/api/midnight/service/[...path]/route.ts), never from the browser directly.
//
//   GET  /health                         { ok, network, auctioneerPk, busy, queued }
//   GET  /auction?lot=<64 hex>           AuctionState | null, plus bidderNames
//   POST /auction/open    { lot, reserveLkr }              -> { job }
//   POST /auction/bid     { lot, bidder: {id,name}, amountLkr } -> { job }
//   POST /auction/reveal  { lot, startLkr }                -> { job }
//   POST /auction/lower   { lot, stepLkr }                 -> { job }
//   GET  /job/<id>                       { state: queued|running|done|failed, result?, error? }
//
// Writes run one at a time (one wallet pays every fee) and take about a minute each (proof + block), so
// they are jobs: the app posts, then polls /job/<id>.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { AuctionError, type AuctionService, type AuctionState } from './auction-service-core.js';

type Job = { id: string; label: string; state: 'queued' | 'running' | 'done' | 'failed'; result?: AuctionState; error?: string; at: number };

export type ServiceHttpOptions = {
  network: string;
  /** turn an unknown error into a short, human message for the auctioneer */
  explain?: (e: unknown) => string;
  log?: (line: string) => void;
};

const MAX_BODY = 4096;
const JOB_TTL_MS = 60 * 60_000;

export function createAuctionServer(service: AuctionService, opts: ServiceHttpOptions): Server {
  const jobs = new Map<string, Job>();
  let chain: Promise<unknown> = Promise.resolve();
  let running = 0;
  const log = opts.log ?? (() => {});
  const explain = opts.explain ?? ((e: unknown) => (e instanceof Error ? e.message.split('\n')[0]! : String(e)));

  const enqueue = (label: string, work: () => Promise<AuctionState>): Job => {
    for (const [k, j] of jobs) if (Date.now() - j.at > JOB_TTL_MS) jobs.delete(k);
    const job: Job = { id: randomUUID(), label, state: 'queued', at: Date.now() };
    jobs.set(job.id, job);
    chain = chain.then(async () => {
      job.state = 'running';
      running++;
      log(`▶ ${label}`);
      try {
        job.result = await work();
        job.state = 'done';
        log(`✓ ${label}`);
      } catch (e) {
        job.state = 'failed';
        job.error = e instanceof AuctionError ? e.message : explain(e);
        log(`✗ ${label}: ${job.error}`);
      } finally {
        running--;
      }
    });
    return job;
  };

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const readJson = (req: IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) reject(new AuctionError('Request too large'));
        else chunks.push(c);
      });
      req.on('end', () => {
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
          resolve(v as Record<string, unknown>);
        } catch {
          reject(new AuctionError('Body must be a JSON object'));
        }
      });
      req.on('error', reject);
    });

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '');
    try {
      if (req.method === 'GET' && p === '/health') {
        return send(res, 200, { ok: true, network: opts.network, auctioneerPk: service.auctioneerPk, busy: running > 0, queued: [...jobs.values()].filter((j) => j.state === 'queued').length });
      }
      if (req.method === 'GET' && p === '/auction') {
        const lot = url.searchParams.get('lot') ?? '';
        const auction = await service.getAuction(lot);
        return send(res, 200, { auction, bidderNames: auction ? service.bidderNames(lot) : {} });
      }
      if (req.method === 'GET' && p.startsWith('/job/')) {
        const job = jobs.get(p.slice(5));
        if (!job) return send(res, 404, { error: 'Unknown job (the service may have restarted). Refresh the auction.' });
        const { id, state, result, error, label } = job;
        return send(res, 200, { id, label, state, result, error });
      }
      if (req.method === 'POST' && p.startsWith('/auction/')) {
        const b = await readJson(req);
        const lot = String(b['lot'] ?? '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(lot)) throw new AuctionError('The lot name must be the 64-hex Cardano NFT asset name');
        const short = lot.slice(0, 8);
        let job: Job;
        switch (p) {
          case '/auction/open':
            job = enqueue(`open auction for ${short}…`, () => service.openAuction(lot, b['reserveLkr'] as number));
            break;
          case '/auction/bid': {
            const bidder = (b['bidder'] ?? {}) as { id: string; name: string };
            job = enqueue(`sealed bid by ${String(bidder.name ?? bidder.id)} on ${short}…`, () => service.placeBid(bidder, lot, b['amountLkr'] as number));
            break;
          }
          case '/auction/reveal':
            job = enqueue(`start reveal on ${short}…`, () => service.startReveal(lot, b['startLkr'] as number));
            break;
          case '/auction/lower':
            job = enqueue(`lower threshold on ${short}…`, () => service.lowerThreshold(lot, b['stepLkr'] as number));
            break;
          default:
            return send(res, 404, { error: 'Not found' });
        }
        return send(res, 202, { job: job.id });
      }
      return send(res, 404, { error: 'Not found' });
    } catch (e) {
      if (e instanceof AuctionError) return send(res, e.status, { error: e.message });
      return send(res, 502, { error: explain(e) });
    }
  });
}
