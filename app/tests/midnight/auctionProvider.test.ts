// End to end, offline: the app's Midnight AuctionProvider (src/lib/data/midnight.ts) drives the real bidder
// service over HTTP (contracts/midnight/cli/service-http.ts), which runs the compiled sealed_auction circuits on
// the local simulator. The closed auction then goes through the browser gate (saleFromAuction) and the server's
// SaleVerifier, exactly as the Auction page and /api/cardano/tx/prepare would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { newParty } from "../../../contracts/midnight/src/witnesses";
import { AuctionService } from "../../../contracts/midnight/cli/auction-service-core";
import { createAuctionServer } from "../../../contracts/midnight/cli/service-http";
import { MemoryRecords, SimBackend } from "../../../contracts/midnight/test/sim-backend";
import { midnightAuction, midnightName } from "../../src/lib/data/midnight";
import { saleFromAuction } from "../../src/lib/cardano/saleHandoff";
import { createMidnightSaleVerifier, type AuctionPublicView } from "../../src/lib/midnight/saleVerifier";
import type { Party } from "../../src/lib/types";

const auctioneer: Party = { id: "a".repeat(56), name: "Auction house", role: "auctioneer" };
const factory: Party = { id: "f".repeat(56), name: "Factory", role: "factory" };
const broker: Party = { id: "b".repeat(56), name: "Broker", role: "broker" };
const exporter: Party = { id: "e".repeat(56), name: "Exporter", role: "exporter" };

async function world() {
  const backend = new SimBackend();
  const service = new AuctionService(backend, new MemoryRecords(), { network: "preview", auctioneer: newParty(), settleTimeoutMs: 50, sleep: async () => {} });
  const server = createAuctionServer(service, { network: "preview" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const provider = midnightAuction({ base, pollMs: 5 });
  // what the SaleVerifier reads from the indexer, here from the simulator
  const read = async (address: string): Promise<AuctionPublicView | null> => {
    const l = await backend.read(address);
    if (!l) return null;
    const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
    return { phase: l.phase, lotId: hex(l.lotId), auctioneer: hex(l.auctioneer), winner: hex(l.winner), winningPrice: l.winningPrice };
  };
  const verifier = createMidnightSaleVerifier({ indexer: "x", indexerWS: "x", auctioneerPk: service.auctioneerPk }, read);
  return { provider, verifier, service, close: () => server.close() };
}

test("a real sealed-bid auction from the Auction page's calls ends in a sale the server verifies", async () => {
  const w = await world();
  try {
    const lotName = randomBytes(32).toString("hex");
    assert.equal(await w.provider.getAuction(lotName), null);
    let a = await w.provider.openAuction(auctioneer, lotName, 1200);
    assert.equal(a.phase, "BIDDING");
    await w.provider.placeBid(factory, lotName, 1300);
    await w.provider.placeBid(broker, lotName, 1450);
    a = await w.provider.placeBid(exporter, lotName, 1380);
    assert.equal(a.bidCount, 3);
    await w.provider.startReveal(auctioneer, lotName, 1600);
    await w.provider.lowerThreshold(auctioneer, lotName, 50);
    await w.provider.lowerThreshold(auctioneer, lotName, 50);
    a = await w.provider.lowerThreshold(auctioneer, lotName, 50);
    assert.equal(a.phase, "CLOSED");
    assert.equal(a.winningPriceLkr, 1450);

    // the page can show who won
    await w.provider.getAuction(lotName);
    assert.equal(midnightName(a.winner!), "Broker");

    // browser gate, then the server's verifier: the sale that would be written to Cardano
    const sale = saleFromAuction(a, { lotName, stage: "Brokered" });
    assert.deepEqual(sale, { winner: a.winner, priceLkr: 1450, auctionId: a.auctionId });
    assert.deepEqual(await w.verifier(sale, lotName), { ok: true });
    assert.deepEqual(await w.verifier({ ...sale, priceLkr: 1500 }, lotName), { ok: false, reason: "Price does not match the auction" });
  } finally {
    w.close();
  }
});

test("the provider refuses wrong roles locally and passes the service's refusals through", async () => {
  const w = await world();
  try {
    const lotName = randomBytes(32).toString("hex");
    await assert.rejects(w.provider.openAuction(factory, lotName, 1200), /Only the auctioneer/);
    await w.provider.openAuction(auctioneer, lotName, 1200);
    await assert.rejects(w.provider.placeBid(auctioneer, lotName, 1300), /auctioneer can't bid/);
    await assert.rejects(w.provider.placeBid(broker, lotName, 900), /below reserve/);
    await assert.rejects(w.provider.lowerThreshold(auctioneer, lotName, 50), /Not in the reveal/);
    await assert.rejects(w.provider.getAuction("not-a-lot"), /64-hex/);
  } finally {
    w.close();
  }
});

test("a service that is not running gives a clear message", async () => {
  const provider = midnightAuction({ base: "http://127.0.0.1:9", pollMs: 5 });
  await assert.rejects(provider.getAuction("a".repeat(64)), /fetch failed|ECONNREFUSED/);
});
