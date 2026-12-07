// Offline test for `npm run stage`: drives the real bidder service HTTP front (compiled circuits on the
// simulator) to each target, resumes after a stop, and refuses bad options. Run: npm run test:service
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { newParty } from '../src/witnesses.js';
import { AuctionService } from '../cli/auction-service-core.js';
import { createAuctionServer } from '../cli/service-http.js';
import { parseArgs, stageAuction, type StageOptions } from '../cli/stage-auction.js';
import { MemoryRecords, SimBackend } from './sim-backend.js';

async function withService(fn: (url: string) => Promise<void>) {
  const service = new AuctionService(new SimBackend(), new MemoryRecords(), { network: 'preview', auctioneer: newParty(), settleTimeoutMs: 50, sleep: async () => {} });
  const server = createAuctionServer(service, { network: 'preview' });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

const opts = (url: string, lot: string, to: StageOptions['to']): StageOptions => ({ lot, to, reserve: 1200, bids: [1300, 1450, 1380], start: 1600, step: 50, url, pollMs: 5 });
const lot = () => randomBytes(32).toString('hex');

test('stage: bidding, then reveal, then closed, each run doing only what is missing', async () => {
  await withService(async (url) => {
    const l = lot();
    let r = await stageAuction(opts(url, l, 'bidding'));
    assert.equal(r.auction.phase, 'BIDDING');
    assert.equal(r.auction.bidCount, 3);
    assert.equal(r.steps, 4); // open + 3 bids
    assert.deepEqual(Object.values(r.names).sort(), ['Bidder A (demo)', 'Bidder B (demo)', 'Bidder C (demo)']);

    r = await stageAuction(opts(url, l, 'bidding'));
    assert.equal(r.steps, 0, 'rerun at the target does nothing');

    r = await stageAuction(opts(url, l, 'reveal'));
    assert.equal(r.auction.phase, 'REVEAL');
    assert.equal(r.auction.thresholdLkr, 1600);
    assert.equal(r.steps, 1);

    r = await stageAuction(opts(url, l, 'closed'));
    assert.equal(r.auction.phase, 'CLOSED');
    assert.equal(r.auction.winningPriceLkr, 1450);
    assert.equal(r.names[r.auction.winner!], 'Bidder B (demo)');
    assert.equal(r.steps, 3); // 1600 -> 1550 -> 1500 -> 1450, B claims

    r = await stageAuction(opts(url, l, 'bidding'));
    assert.equal(r.steps, 0, 'a closed auction is never reopened or rebid');
    assert.equal(r.auction.phase, 'CLOSED');
  });
});

test('stage: resumes a half-done auction (some bids already sealed)', async () => {
  await withService(async (url) => {
    const l = lot();
    await stageAuction({ ...opts(url, l, 'bidding'), bids: [1300] }); // stopped after Bidder A
    const r = await stageAuction(opts(url, l, 'closed'));
    assert.equal(r.steps, 2 + 1 + 3); // B + C, reveal, 3 lowers
    assert.equal(r.auction.bidCount, 3);
    assert.equal(r.auction.winningPriceLkr, 1450);
  });
});

test('stage: bad options are refused before anything is sent', async () => {
  let calls = 0;
  const f = async () => { calls++; return new Response('{}'); };
  const base = { ...opts('http://x', lot(), 'closed'), fetch: f };
  await assert.rejects(stageAuction({ ...base, lot: 'abc' }), /64-hex/);
  await assert.rejects(stageAuction({ ...base, bids: [900, 1450] }), /at or above the reserve/);
  await assert.rejects(stageAuction({ ...base, start: 1400 }), /--start/);
  await assert.rejects(stageAuction({ ...base, bids: [] }), /--bids/);
  assert.equal(calls, 0);

  assert.match(parseArgs(['--lot', 'random']).lot, /^[0-9a-f]{64}$/);
  assert.equal(parseArgs(['--lot', 'random']).to, 'bidding');
  assert.deepEqual(parseArgs(['--lot', 'AB'.repeat(32), '--to', 'reveal', '--bids', '1250, 1500']).bids, [1250, 1500]);
  assert.throws(() => parseArgs(['--lot', 'random', '--to', 'later']), /--to/);
  assert.throws(() => parseArgs([]), /usage/);
  assert.throws(() => parseArgs(['--lot', 'random', '--step', '-5']), /positive/);
});

test('stage: a service that is not running fails with its error, not a hang', async () => {
  await assert.rejects(stageAuction({ ...opts('http://127.0.0.1:9', lot(), 'bidding') }), /fetch failed|ECONNREFUSED/);
});
