// Offline tests for the bidder service (npm run service): the real compiled circuits on the local simulator,
// driven exactly as the app drives them. Run: npm run test:service
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { newParty } from '../src/witnesses.js';
import { AuctionService, publicKeyOf } from '../cli/auction-service-core.js';
import { createAuctionServer } from '../cli/service-http.js';
import { MemoryRecords, SimBackend } from './sim-backend.js';

const lot = () => randomBytes(32).toString('hex');
const A = { id: 'buyer-a', name: 'Bidder A (demo)' };
const B = { id: 'buyer-b', name: 'Bidder B (demo)' };
const C = { id: 'buyer-c', name: 'Bidder C (demo)' };

function world() {
  const backend = new SimBackend();
  const records = new MemoryRecords();
  const service = new AuctionService(backend, records, { network: 'preview', auctioneer: newParty(), settleTimeoutMs: 50, sleep: async () => {} });
  return { backend, records, service };
}

test('the TypeScript public key matches what the contract stores as auctioneer', async () => {
  const { service, backend } = world();
  const l = lot();
  const a = await service.openAuction(l, 1200);
  const ledgerView = await backend.read(a.auctionId);
  assert.equal(Buffer.from(ledgerView!.auctioneer).toString('hex'), service.auctioneerPk);
});

test('full auction through the service: highest sealed bid wins at its own price, losing bids never public', async () => {
  const { service, backend, records } = world();
  const l = lot();
  assert.equal(await service.getAuction(l), null);

  let a = await service.openAuction(l, 1200);
  assert.equal(a.phase, 'BIDDING');
  assert.equal(a.lotName, l);
  assert.equal(a.reservePriceLkr, 1200);

  await service.placeBid(A, l, 1300);
  await service.placeBid(B, l, 1450);
  a = await service.placeBid(C, l, 1380);
  assert.equal(a.bidCount, 3);
  assert.equal(a.commitments.length, 3);

  a = await service.startReveal(l, 1600);
  assert.equal(a.phase, 'REVEAL');
  assert.equal(a.thresholdLkr, 1600);
  a = await service.lowerThreshold(l, 50); // 1550
  a = await service.lowerThreshold(l, 50); // 1500
  assert.equal(a.phase, 'REVEAL');
  a = await service.lowerThreshold(l, 50); // 1450 -> B claims automatically
  assert.equal(a.phase, 'CLOSED');
  assert.equal(a.winningPriceLkr, 1450);
  const bPk = publicKeyOf((await backend.getPrivate(a.auctionId, 'bidder:buyer-b'))!.secretKey);
  assert.equal(a.winner, bPk);
  assert.equal(service.bidderNames(l)[bPk], 'Bidder B (demo)');

  // what the app's SaleVerifier checks
  const pub = await backend.read(a.auctionId);
  assert.equal(Buffer.from(pub!.auctioneer).toString('hex'), service.auctioneerPk);
  assert.equal(Buffer.from(pub!.lotId).toString('hex'), l);

  // privacy: losing amounts appear nowhere in what the app receives or the public record
  const numbers: number[] = [];
  JSON.stringify([a, records.list()], (_k, v) => (typeof v === 'number' && numbers.push(v), v));
  for (const v of [1300, 1380]) assert.ok(!numbers.includes(v), `${v} leaked`);
  assert.deepEqual(records.list()[0]!.result, { winnerPk: bPk, winningPrice: 1450 });

  // the auctioneer claimed nothing; only B ever called claimWin
  assert.deepEqual(backend.calls.filter((c) => c.circuit === 'claimWin').map((c) => c.who), ['bidder:buyer-b']);
});

test('a bidder can replace their bid; the count stays the same and the new bid counts', async () => {
  const { service } = world();
  const l = lot();
  await service.openAuction(l, 1200);
  await service.placeBid(A, l, 1300);
  let a = await service.placeBid(A, l, 1500);
  assert.equal(a.bidCount, 1);
  a = await service.startReveal(l, 1500); // A's sealed 1500 >= 1500: claims at once
  assert.equal(a.phase, 'CLOSED');
  assert.equal(a.winningPriceLkr, 1500);
});

test('lowering stops at the reserve, then the auction closes with no sale and can be reopened', async () => {
  const { service } = world();
  const l = lot();
  await service.openAuction(l, 1200);
  await service.startReveal(l, 1250);
  let a = await service.lowerThreshold(l, 100); // would be 1150: clamped to 1200, nobody bid -> close
  assert.equal(a.phase, 'CLOSED');
  assert.equal(a.winner, null);
  assert.equal(a.winningPriceLkr, null);
  assert.equal(a.thresholdLkr, 1200);

  const again = await service.openAuction(l, 1100);
  assert.notEqual(again.auctionId, a.auctionId);
  a = (await service.getAuction(l))!;
  assert.equal(a.auctionId, again.auctionId, 'getAuction returns the newest auction for the lot');
  assert.equal(a.reservePriceLkr, 1100);
});

test('refusals happen before anything is sent', async () => {
  const { service, backend } = world();
  const l = lot();
  await assert.rejects(service.openAuction('nope', 1200), /64-hex/);
  await assert.rejects(service.openAuction(l, 0), /positive whole number/);
  await assert.rejects(service.placeBid(A, l, 1300), /No auction/);
  await service.openAuction(l, 1200);
  await assert.rejects(service.openAuction(l, 1200), /already has an open auction/);
  const before = backend.calls.length;
  await assert.rejects(service.placeBid(A, l, 1000), /below reserve/);
  await assert.rejects(service.placeBid(A, l, 1300.5), /whole number/);
  await assert.rejects(service.placeBid({ id: 'x y', name: 'x' }, l, 1300), /Unknown bidder/);
  await assert.rejects(service.lowerThreshold(l, 50), /Not in the reveal/);
  await assert.rejects(service.startReveal(l, 1100), /at least the reserve/);
  assert.equal(backend.calls.length, before, 'no transaction for a refused request');
});

test('a sold lot cannot be auctioned again', async () => {
  const { service } = world();
  const l = lot();
  await service.openAuction(l, 1200);
  await service.placeBid(A, l, 1300);
  await service.startReveal(l, 1300);
  await assert.rejects(service.openAuction(l, 1200), /already sold/);
});

test('indexer lag after a write is waited out', async () => {
  const backend = new SimBackend();
  let slept = 0;
  const service = new AuctionService(backend, new MemoryRecords(), { network: 'preview', auctioneer: newParty(), settleTimeoutMs: 10_000, sleep: async () => { slept++; } });
  const l = lot();
  backend.lagReads = 2;
  const a = await service.openAuction(l, 1200);
  assert.equal(a.phase, 'BIDDING');
  assert.equal(slept, 2);
});

test('HTTP: jobs run one at a time and report results and refusals', async () => {
  const { service } = world();
  const server = createAuctionServer(service, { network: 'preview' });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const job = async (id: string) => {
    for (;;) {
      const j = (await fetch(`${base}/job/${id}`).then((r) => r.json())) as any;
      if (j.state === 'done' || j.state === 'failed') return j;
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  try {
    const health = (await fetch(`${base}/health`).then((r) => r.json())) as any;
    assert.equal(health.auctioneerPk, service.auctioneerPk);
    const l = lot();
    const opened = await post('/auction/open', { lot: l, reserveLkr: 1200 });
    assert.equal(opened.status, 202);
    // queued behind the open: still runs in order
    const b1 = await post('/auction/bid', { lot: l, bidder: A, amountLkr: 1300 });
    assert.equal((await job(opened.body.job)).state, 'done');
    const r1 = await job(b1.body.job);
    assert.equal(r1.state, 'done');
    assert.equal(r1.result.bidCount, 1);
    const low = await job((await post('/auction/bid', { lot: l, bidder: B, amountLkr: 900 })).body.job);
    assert.equal(low.state, 'failed');
    assert.match(low.error, /below reserve/);

    const got = (await fetch(`${base}/auction?lot=${l}`).then((r) => r.json())) as any;
    assert.equal(got.auction.bidCount, 1);
    assert.deepEqual(Object.values(got.bidderNames), ['Bidder A (demo)']);

    assert.equal((await fetch(`${base}/auction?lot=zz`)).status, 400);
    assert.equal((await fetch(`${base}/job/nope`)).status, 404);
    assert.equal((await post('/auction/other', { lot: l })).status, 404);
    assert.equal((await post('/auction/open', { lot: 'zz', reserveLkr: 1 })).status, 400, 'bad lot refused before queueing');
    assert.equal((await fetch(`${base}/auction/open`, { method: 'POST', body: 'not json' })).status, 400);
  } finally {
    server.close();
  }
});
