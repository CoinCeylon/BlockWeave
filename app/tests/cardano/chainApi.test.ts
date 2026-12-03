// D7a, offline: the read-only chain API (cache, config, error mapping), the server config loader, the
// browser-side data source, and the route handlers. No network: the reader is a stub, fetch is a stub.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BlockfrostError } from "../../src/lib/cardano/blockfrost";
import { ChainConfigError, createChainApi, httpError, partiesFromRoles } from "../../src/lib/cardano/chainApi";
import { ChainViewError, type LotViewContext, type LotViewReader } from "../../src/lib/cardano/lotView";
import { loadServerChainConfig } from "../../src/lib/cardano/serverConfig";
import { chainSource } from "../../src/lib/data/cardano";
import { loadDeployment } from "../../scripts/cardano/context";
import { ROLES } from "../../src/lib/cardano/script";

const KEYS = { estate: "e1".repeat(28), factory: "f2".repeat(28), broker: "b3".repeat(28), auctioneer: "a4".repeat(28), exporter: "c5".repeat(28) };
const ctx: LotViewContext = { policyId: "ab".repeat(28), scriptAddress: "addr_test1_script", roleKeys: KEYS };
const SECRET = "preprodSECRETSECRETSECRET1234";

function countingReader() {
  const calls = { addressUtxos: 0, assetTransactions: 0 };
  let fail: Error | null = null;
  const reader: LotViewReader = {
    addressUtxos: async () => { calls.addressUtxos++; if (fail) throw fail; return []; },
    addressUtxosWithAsset: async () => { if (fail) throw fail; return []; },
    assetTransactions: async () => { calls.assetTransactions++; if (fail) throw fail; return []; },
    txUtxos: async () => null,
  };
  return { reader, calls, failWith: (e: Error | null) => { fail = e; } };
}

// ---- cache ---------------------------------------------------------------------------------------

test("lists are cached for the ttl, then read again", async () => {
  const { reader, calls } = countingReader();
  let t = 0;
  const api = createChainApi({ reader, ctx, ttlMs: 10_000, now: () => t });
  await api.lots(); await api.lots(); await api.lots();
  assert.equal(calls.addressUtxos, 1);
  t = 9_999; await api.lots();
  assert.equal(calls.addressUtxos, 1);
  t = 10_001; await api.lots();
  assert.equal(calls.addressUtxos, 2);
});

test("concurrent requests share one chain read", async () => {
  const { reader, calls } = countingReader();
  const api = createChainApi({ reader, ctx });
  await Promise.all([api.lots(), api.lots(), api.lots(), api.lots()]);
  assert.equal(calls.addressUtxos, 1);
});

test("failures are never cached: the next request reads again", async () => {
  const { reader, calls, failWith } = countingReader();
  const api = createChainApi({ reader, ctx });
  failWith(new Error("HTTP 429"));
  await assert.rejects(() => api.lots(), /429/);
  failWith(null);
  assert.deepEqual(await api.lots(), { lots: [], rejected: [] });
  assert.equal(calls.addressUtxos, 2);
});

test("a lot that was not found is not cached (a just-minted lot may be a few seconds behind Blockfrost)", async () => {
  const { reader, calls } = countingReader();
  const api = createChainApi({ reader, ctx });
  assert.equal(await api.lot("11".repeat(32)), null);
  assert.equal(await api.lot("11".repeat(32)), null);
  assert.equal(calls.assetTransactions, 2);
});

// ---- public config -----------------------------------------------------------------------------

test("the public config has the five registered parties (id = key hash) and says it is not writable", () => {
  const api = createChainApi({ reader: countingReader().reader, ctx });
  const c = api.config();
  assert.equal(c.writable, false);
  assert.equal(c.network, "preprod");
  assert.deepEqual(c.parties.map((p) => p.role), [...ROLES]);
  assert.deepEqual(c.parties.map((p) => p.id), ROLES.map((r) => KEYS[r]));
  assert.deepEqual(partiesFromRoles(KEYS).map((p) => p.name), ["Estate", "Factory", "Broker", "Auction house", "Exporter"]);
  assert.ok(!JSON.stringify(c).includes(SECRET));
});

// ---- failures as HTTP answers ----------------------------------------------------------------------

test("failures map to safe statuses; the project id is redacted and unexpected errors are not echoed", () => {
  assert.equal(httpError(new ChainConfigError("BLOCKFROST_PROJECT_ID is not set")).status, 503);
  assert.equal(httpError(new ChainViewError("NFT left the script")).status, 422);
  const bf = httpError(new BlockfrostError(`Blockfrost request failed ${SECRET}: HTTP 403`), [SECRET]);
  assert.equal(bf.status, 502);
  assert.ok(!bf.error.includes(SECRET) && bf.error.includes("[redacted]"));
  const other = httpError(new Error(`boom with ${SECRET} inside`), [SECRET]);
  assert.equal(other.status, 500);
  assert.ok(!other.error.includes(SECRET) && !other.error.includes("boom"));
});

// ---- server config -----------------------------------------------------------------------------

function tmpRepo(manifest: object | null, name = "preprod-dev"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "teatrail-cfg-"));
  fs.mkdirSync(path.join(root, "deployments"));
  fs.mkdirSync(path.join(root, "app", "deep"), { recursive: true });
  if (manifest) fs.writeFileSync(path.join(root, "deployments", `${name}.json`), JSON.stringify(manifest));
  return root;
}
const goodManifest = { network: "preprod", policyId: ctx.policyId, scriptAddress: "addr_test1wabc", roles: KEYS };
const env = { BLOCKFROST_PROJECT_ID: SECRET };

test("the manifest is found by walking up from a nested working directory", () => {
  const root = tmpRepo(goodManifest);
  const c = loadServerChainConfig(env, path.join(root, "app", "deep"));
  assert.equal(c.policyId, ctx.policyId);
  assert.deepEqual(c.roles, KEYS);
  assert.equal(c.blockfrostProjectId, SECRET);
});

test("a missing or malformed manifest, wrong network or bad key is a ChainConfigError with a fix", () => {
  const expectErr = (root: string, e: Record<string, string | undefined>, re: RegExp) =>
    assert.throws(() => loadServerChainConfig(e, path.join(root, "app")), (err: unknown) => err instanceof ChainConfigError && re.test((err as Error).message));
  expectErr(tmpRepo(null), env, /was not found/);
  expectErr(tmpRepo({ ...goodManifest, network: "mainnet" }), env, /only Preprod/);
  expectErr(tmpRepo({ ...goodManifest, policyId: "zz" }), env, /policyId/);
  expectErr(tmpRepo({ ...goodManifest, scriptAddress: "addr1qxyz" }), env, /Preprod scriptAddress/);
  expectErr(tmpRepo({ ...goodManifest, roles: { ...KEYS, broker: "12" } }), env, /broker key/);
  expectErr(tmpRepo(goodManifest), {}, /BLOCKFROST_PROJECT_ID is not set/);
  expectErr(tmpRepo(goodManifest), { BLOCKFROST_PROJECT_ID: "preprodXXXXXXXX" }, /is not set/);
  expectErr(tmpRepo(goodManifest), { BLOCKFROST_PROJECT_ID: "mainnetABCDEFGH" }, /not a Preprod project/);
  expectErr(tmpRepo(goodManifest), { ...env, TEATRAIL_DEPLOYMENT: "../../etc/passwd" }, /plain deployment name/);
});

test("the key is also read from the repo-root .env.local (Next only loads app/.env.local); the environment wins; only that variable is read", () => {
  const root = tmpRepo(goodManifest);
  fs.writeFileSync(path.join(root, ".env.local"), `# comment\r\nOTHER_SECRET=nope\r\nBLOCKFROST_PROJECT_ID="${SECRET}"\r\n`);
  const cfg = loadServerChainConfig({}, path.join(root, "app"));
  assert.equal(cfg.blockfrostProjectId, SECRET);
  assert.ok(!JSON.stringify(cfg).includes("nope"));
  assert.equal(loadServerChainConfig({ BLOCKFROST_PROJECT_ID: "preprodFROMENVIRONMENT1" }, path.join(root, "app")).blockfrostProjectId, "preprodFROMENVIRONMENT1");
  fs.writeFileSync(path.join(root, "app", ".env.local"), "BLOCKFROST_PROJECT_ID=preprodAPPLEVELFILE123\n");
  assert.equal(loadServerChainConfig({}, path.join(root, "app")).blockfrostProjectId, "preprodAPPLEVELFILE123", "app/.env.local is looked at first");
});

test("the repo's own manifest loads and agrees with the proven deployment (policy, script address, role keys)", () => {
  const c = loadServerChainConfig(env, process.cwd());
  const d = loadDeployment("preprod-dev"); // recomputes the script from the blueprint and the registry
  assert.equal(c.policyId, d.script.policyId);
  assert.equal(c.scriptAddress, d.script.scriptAddress);
  assert.deepEqual(c.roles, Object.fromEntries(ROLES.map((r) => [r, d.registry[r][0]])));
});

// ---- the route handlers --------------------------------------------------------------------------

const saved = { id: process.env.BLOCKFROST_PROJECT_ID, dep: process.env.TEATRAIL_DEPLOYMENT };
afterEach(() => {
  if (saved.id === undefined) delete process.env.BLOCKFROST_PROJECT_ID; else process.env.BLOCKFROST_PROJECT_ID = saved.id;
  if (saved.dep === undefined) delete process.env.TEATRAIL_DEPLOYMENT; else process.env.TEATRAIL_DEPLOYMENT = saved.dep;
  globalThis.fetch = realFetch;
});
const realFetch = globalThis.fetch;

test("route handlers: malformed lot name is a 400 before any config or chain access; missing key is a 503 that names the fix", async () => {
  process.env.BLOCKFROST_PROJECT_ID = "preprodXXXXXXXXXXXX"; // the documented placeholder: counts as "not set" and keeps this test off the network and off any real .env.local
  const lotRoute = await import("../../src/app/api/cardano/lots/[name]/route");
  const bad = await lotRoute.GET(new Request("http://x/api/cardano/lots/zz"), { params: Promise.resolve({ name: "zz" }) });
  assert.equal(bad.status, 400);
  const good = await lotRoute.GET(new Request("http://x"), { params: Promise.resolve({ name: "ab".repeat(32) }) });
  assert.equal(good.status, 503);
  assert.match(((await good.json()) as { error: string }).error, /BLOCKFROST_PROJECT_ID/);
  const cfg = await (await import("../../src/app/api/cardano/config/route")).GET();
  assert.equal(cfg.status, 503);
  const lots = await (await import("../../src/app/api/cardano/lots/route")).GET();
  assert.equal(lots.status, 503);
});

// ---- the browser-side data source ------------------------------------------------------------------

const stubFetch = (status: number, body: unknown, seen: string[] = []) => {
  globalThis.fetch = (async (url: string) => { seen.push(String(url)); return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }) as typeof fetch;
  return seen;
};

test("chainSource reads lots and one lot through the API; a 404 is null; other failures carry the server's message", async () => {
  const seen = stubFetch(200, { lots: [{ lotName: "x" }] });
  assert.deepEqual(await chainSource.listLots(), [{ lotName: "x" }] as never);
  assert.deepEqual(seen, ["/api/cardano/lots"]);

  stubFetch(200, { lotName: "ab".repeat(32), history: [] });
  assert.equal((await chainSource.getLot("ab".repeat(32)))?.history.length, 0);

  stubFetch(404, { error: "none" });
  assert.equal(await chainSource.getLot("ab".repeat(32)), null);

  stubFetch(503, { error: "BLOCKFROST_PROJECT_ID is not set" });
  await assert.rejects(() => chainSource.listLots(), /BLOCKFROST_PROJECT_ID is not set/);
  await assert.rejects(() => chainSource.getLot("ab".repeat(32)), /BLOCKFROST_PROJECT_ID is not set/);

  globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  await assert.rejects(() => chainSource.listLots(), /Could not reach the TeaTrail server/);
});

test("chainSource never calls the server for a malformed lot name", async () => {
  const seen = stubFetch(200, {});
  assert.equal(await chainSource.getLot("../../etc/passwd"), null);
  assert.deepEqual(seen, []);
});

test("chain mode without a connected wallet: writes refuse before anything is sent; Midnight calls refuse", async () => {
  const seen = stubFetch(200, {});
  const party = { id: KEYS.estate, name: "Estate", role: "estate" as const };
  await assert.rejects(() => chainSource.createLot(party, { region: "r", grade: "g", weightKg: 1, harvestDate: 1, note: "" }), /Connect your wallet/);
  await assert.rejects(() => chainSource.advanceLot(party, "ab".repeat(32), "n"), /Connect your wallet/);
  await assert.rejects(() => chainSource.openAuction(party, "x", 1), /Midnight/);
  await assert.rejects(() => chainSource.placeBid(party, "x", 1), /Midnight/);
  await assert.rejects(() => chainSource.startReveal(party, "x", 1), /Midnight/);
  await assert.rejects(() => chainSource.lowerThreshold(party, "x", 1), /Midnight/);
  assert.equal(await chainSource.getAuction("x"), null);
  assert.deepEqual(seen, [], "no request was made without a wallet");
});

const strip = (f: string) => fs.readFileSync(path.resolve(__dirname, "../..", f), "utf8").replace(/\/\/.*$/gm, "");

test("the read routes and the read API cannot sign or submit", () => {
  for (const f of ["src/lib/cardano/chainApi.ts", "src/app/api/cardano/lots/route.ts", "src/app/api/cardano/lots/[name]/route.ts", "src/app/api/cardano/config/route.ts"])
    assert.ok(!/signTx|submitTx|\.submit\(|loadMnemonic|MeshWallet|MeshTxBuilder|mnemonic/i.test(strip(f)), `${f} must be read only`);
});

test("nothing holds a key: no seed phrase or key loading anywhere in the write path, and the browser files carry no chain code", () => {
  const writePath = [
    "src/lib/cardano/chainTx.ts", "src/lib/cardano/chainWrite.ts", "src/lib/cardano/browserWallet.ts", "src/lib/cardano/serverConfig.ts",
    "src/lib/data/cardano.ts", "src/lib/useWallet.tsx", "src/lib/txProgress.ts",
    "src/app/api/cardano/tx/prepare/route.ts", "src/app/api/cardano/tx/submit/route.ts", "src/app/api/cardano/tx/status/[hash]/route.ts", "src/app/api/cardano/wallet/route.ts",
  ];
  for (const f of writePath) assert.ok(!/mnemonic|MeshWallet|loadMnemonic|privateKey|signingKey|\.secrets|dev-wallets/i.test(strip(f)), `${f} must not touch keys`);
  // these run in the browser: no Mesh/cardano libraries (the contract and evaluator stay on the server) and no Blockfrost key
  for (const f of ["src/lib/cardano/chainWrite.ts", "src/lib/cardano/browserWallet.ts", "src/lib/useWallet.tsx", "src/lib/data/cardano.ts", "src/lib/data/auction.ts", "src/lib/cardano/saleHandoff.ts", "src/lib/txProgress.ts"]) {
    const src = strip(f);
    assert.ok(!/from "@meshsdk|node:crypto|node:fs|BLOCKFROST|process\.env/.test(src), `${f} runs in the browser and must not import server code or secrets`);
  }
});
