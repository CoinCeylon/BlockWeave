// npm run service
//
// The bidder service (Plan B while Lace can't pay Midnight fees, lace#2274): a long-running process on the
// demo laptop that holds the funded CLI wallet, the TeaTrail auctioneer identity and the demo bidders'
// sealed bids, and runs auctions for the app. Needs the full build (npm run compile) and the proof server:
//   docker run -p 6300:6300 midnightntwrk/proof-server:9.0.2
//
// Then in app/.env.local:  NEXT_PUBLIC_MIDNIGHT=service   (and MIDNIGHT_AUCTIONEER_PK=<printed below>)
//
// Trust model (say it in the pitch): this process sees every demo bid. The chain only ever sees hashes,
// the winner and the winning price.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { deployContract, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { logger } from './env.js';
import { startSession } from './session.js';
import { CompiledAuction, assertFullBuild, ledger, Phase } from './contract.js';
import { ledgerState } from './providers.js';
import { DEPLOYMENTS_DIR } from './status.js';
import { isTransient } from './auction-plan.js';
import { walletSeed } from './env.js';
import { AuctionService, type AuctionBackend, type AuctionRecord, type LedgerView, type PhaseName, type RecordStore } from './auction-service-core.js';
import { createAuctionServer } from './service-http.js';
import type { AuctionPrivateState } from '../src/witnesses.js';

const PORT = Number(process.env['MIDNIGHT_SERVICE_PORT'] ?? 8787);

try {
  assertFullBuild();
} catch (e) {
  logger.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
const s = await startSession({ needFunds: true }).catch((e: unknown) => {
  logger.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
const { providers, config } = s;

// One auctioneer identity for every auction, derived from the wallet seed (no extra secret to keep).
const auctioneer: AuctionPrivateState = {
  secretKey: new Uint8Array(createHash('sha256').update(`teatrail:auctioneer:v1:${walletSeed(config)}`).digest()),
  bidAmount: 0n,
  bidSalt: new Uint8Array(32),
};

const backend: AuctionBackend = {
  async deploy(lotId, reserve, initialPrivateState) {
    const deployed = await deployContract(providers, {
      compiledContract: CompiledAuction,
      privateStateId: 'auctioneer',
      initialPrivateState,
      args: [lotId, reserve],
    });
    return deployed.deployTxData.public.contractAddress;
  },
  async call(address, privateStateId, circuitId, args = []) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await submitCallTx(providers, { compiledContract: CompiledAuction, contractAddress: address, privateStateId, circuitId, args } as any);
  },
  async read(address): Promise<LedgerView | null> {
    const read = await providers.publicDataProvider.queryContractState(address);
    if (read === null) return null;
    const l = ledger(ledgerState(read));
    return { ...l, phase: Phase[l.phase] as PhaseName, commitments: [...l.commitments] };
  },
  async getPrivate(address, id) {
    return ((await providers.privateStateProvider.forContract(address).get(id)) as AuctionPrivateState | null) ?? null;
  },
  async setPrivate(address, id, state) {
    await providers.privateStateProvider.forContract(address).set(id, state);
  },
};

const records: RecordStore = {
  list() {
    try {
      return readdirSync(DEPLOYMENTS_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(DEPLOYMENTS_DIR + f, 'utf8')) as AuctionRecord);
    } catch {
      return [];
    }
  },
  save(r) {
    mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
    writeFileSync(`${DEPLOYMENTS_DIR}${r.address}.json`, JSON.stringify(r, null, 2) + '\n');
  },
};

const service = new AuctionService(backend, records, { network: config.name, auctioneer });

const explain = (e: unknown): string => {
  const text = e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause ?? '')}` : String(e);
  if (/6300|proof.?server|ECONNREFUSED 127\.0\.0\.1/i.test(text)) return 'The proof server is not running on this laptop. Start it and try again.';
  if (/Only the auctioneer/.test(text)) return 'Only the auctioneer can do that.';
  if (/Bid below reserve/.test(text)) return 'Bid below reserve.';
  if (isTransient(e)) return 'Midnight did not answer in time. The step may or may not have gone through: refresh before trying again.';
  return (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200);
};

const server = createAuctionServer(service, { network: config.name, explain, log: (l) => logger.info(l) });
server.listen(PORT, '127.0.0.1', () => {
  logger.info(`Bidder service on http://127.0.0.1:${PORT} (${config.name}).`);
  logger.info(`TeaTrail auctioneer key: ${service.auctioneerPk}`);
  logger.info(`Put it in app/.env.local:  MIDNIGHT_AUCTIONEER_PK=${service.auctioneerPk}`);
  const expected = process.env['MIDNIGHT_AUCTIONEER_PK']?.trim().toLowerCase();
  if (expected && expected !== service.auctioneerPk) logger.warn('MIDNIGHT_AUCTIONEER_PK in this shell differs from this wallet\'s auctioneer key: the app will refuse its results.');
});

const shutdown = () => {
  logger.warn('Stopping bidder service...');
  server.close();
  void s.stop().finally(() => process.exit(0));
};
process.once('SIGTERM', shutdown);
