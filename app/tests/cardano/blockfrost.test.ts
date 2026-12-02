import test from "node:test";
import assert from "node:assert/strict";
import { StrictBlockfrost, type FetchLike } from "../../scripts/cardano/blockfrost";
import { fetchBalances } from "../../scripts/cardano/chain";
import { ROLES } from "../../src/lib/cardano/script";

const KEY = "preprodSECRETKEY1234567890abcdef";
const res = (status: number, body: unknown = []) => ({ status, ok: status >= 200 && status < 300, json: async () => body, text: async () => JSON.stringify(body) });
const mk = (impl: FetchLike, retries = 2) => new StrictBlockfrost({ projectId: KEY, fetchImpl: impl, sleep: async () => {}, retries });
const row = (i: number, ada: number, extra = false) => ({ tx_hash: "cd".repeat(32), output_index: i, amount: [{ unit: "lovelace", quantity: String(ada * 1e6) }, ...(extra ? [{ unit: "abc", quantity: "1" }] : [])] });

test("paginates until a short page and sends the key only as a header", async () => {
  const seen: string[] = [];
  const bf = mk(async (url, init) => {
    seen.push(url);
    assert.equal(init.headers.project_id, KEY);
    assert.ok(!url.includes(KEY), "key must not be in the URL");
    const page = Number(new URL(url).searchParams.get("page"));
    return res(200, page === 1 ? Array.from({ length: 100 }, (_, i) => row(i, 1)) : [row(100, 2)]);
  });
  const u = await bf.addressUtxos("addr_test1x");
  assert.equal(u.length, 101);
  assert.equal(seen.length, 2);
});

test("404 means an unused address: empty, not an error", async () => {
  assert.deepEqual(await mk(async () => res(404)).addressUtxos("addr_test1x"), []);
});

test("auth / client errors throw (never an empty wallet) and do not leak the key", async () => {
  for (const status of [401, 403, 400]) {
    await assert.rejects(mk(async () => res(status)).addressUtxos("addr_test1x"), (e: Error) => /HTTP \d+/.test(e.message) && !e.message.includes(KEY));
  }
});

test("network errors throw after bounded retries and redact the key", async () => {
  let calls = 0;
  const bf = mk(async () => { calls++; throw new Error(`connect failed for ${KEY}`); }, 2);
  await assert.rejects(bf.addressUtxos("addr_test1x"), (e: Error) => !e.message.includes(KEY) && /network error/.test(e.message));
  assert.equal(calls, 3);
});

test("429 is retried and then succeeds; persistent 429 throws", async () => {
  let n = 0;
  assert.equal((await mk(async () => (++n < 3 ? res(429) : res(200, [row(0, 5)]))).addressUtxos("a")).length, 1);
  await assert.rejects(mk(async () => res(429), 1).addressUtxos("a"), /HTTP 429/);
});

test("txInfo: 404 or no block = not confirmed; block present = confirmed with fee", async () => {
  assert.equal(await mk(async () => res(404)).txInfo("h"), null);
  assert.equal(await mk(async () => res(200, { fees: "170000" })).txInfo("h"), null);
  assert.deepEqual(await mk(async () => res(200, { block: "blk1", fees: "170000" })).txInfo("h"), { confirmed: true, block: "blk1", fee: 170000n });
  await assert.rejects(mk(async () => res(500), 0).txInfo("h"));
});

test("rejects non-preprod project ids", () => {
  assert.throws(() => new StrictBlockfrost({ projectId: "mainnetABC" }), /Preprod/);
});

test("fetchBalances sums ADA, counts UTxOs, and only pure-ADA UTxOs count for collateral", async () => {
  const addrs = Object.fromEntries(ROLES.map((r) => [r, `addr_test_${r}`])) as Record<(typeof ROLES)[number], string>;
  const bf = mk(async (url) => (url.includes("addr_test_estate") ? res(200, [row(0, 8), row(1, 40, true), row(2, 2)]) : res(404)));
  const b = await fetchBalances(bf, addrs);
  const estate = b.find((x) => x.role === "estate")!;
  assert.equal(estate.lovelace, 50_000_000n);
  assert.equal(estate.utxoCount, 3);
  assert.equal(estate.largestPureAdaUtxo, 8_000_000n, "the 40 ADA UTxO carries a token, so it is not collateral-safe");
  assert.equal(b.find((x) => x.role === "factory")!.lovelace, 0n);
});

test("a failing provider can never be reported as zero balances", async () => {
  const addrs = Object.fromEntries(ROLES.map((r) => [r, `addr_test_${r}`])) as Record<(typeof ROLES)[number], string>;
  await assert.rejects(fetchBalances(mk(async () => res(403)), addrs));
});
