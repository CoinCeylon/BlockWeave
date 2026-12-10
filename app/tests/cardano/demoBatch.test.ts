// The demo batch (N lots to Brokered), the hybrid-registry guards and the Lace readiness check, all with fakes: the order of
// steps, resuming from any state, stopping on any failure, never repeating a step, waiting for a lagging indexer.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { remainingSteps, runBatch, type BatchDeps, type BatchLot } from "../../scripts/cardano/demoBatch";
import { checkAddress } from "../../scripts/cardano/check-address";
import { deploymentNameFromEnv, heldRoles, requireHeld, type Deployment } from "../../scripts/cardano/context";
import type { UTxO } from "@meshsdk/core";

const N = (i: number) => String(i).padStart(2, "0").repeat(32);

/** A fake chain: minting adds a Harvested lot, an advance moves one stage. `lag` hides the last change for that many reads. */
function chain(initial: BatchLot[] = [], o: { failAt?: { call: number; code: number }; lag?: number; noEffectAt?: number } = {}) {
  let lots = initial.map((l) => ({ ...l }));
  let hidden: BatchLot[] | null = null;
  let lagLeft = 0;
  const calls: string[] = [];
  let n = 0;
  const next = { Harvested: "Processed", Processed: "Brokered" } as Record<string, BatchLot["stage"]>;
  const act = (what: string, apply: () => void): number => {
    n++;
    calls.push(what);
    if (o.failAt?.call === n) return o.failAt.code;
    if (o.noEffectAt === n) return 0;
    const before = lots.map((l) => ({ ...l }));
    apply();
    if (o.lag) { hidden = before; lagLeft = o.lag; }
    return 0;
  };
  const deps: BatchDeps & { calls: string[]; lots: () => BatchLot[]; sleeps: number } = {
    calls, sleeps: 0, lots: () => lots,
    listLots: async () => {
      if (hidden && lagLeft > 0) { lagLeft--; return hidden.map((l) => ({ ...l })); }
      return lots.map((l) => ({ ...l }));
    },
    mint: async (k) => act(`mint ${k}`, () => { lots.push({ name: N(lots.length + 1), stage: "Harvested" }); }),
    advance: async (lot, role) => act(`${role} ${lot.slice(0, 4)}`, () => { const l = lots.find((x) => x.name === lot)!; l.stage = next[l.stage]; }),
    log: () => {},
    sleep: async () => { deps.sleeps++; },
  };
  return deps;
}
const OPTS = { target: 5, maxSteps: 40, progressPollMs: 1 };

test("from nothing: 5 lots at Brokered in 15 steps, in the right order, minting only when no lot needs advancing", async () => {
  const d = chain();
  const r = await runBatch(d, OPTS);
  assert.equal(r.code, 0);
  assert.equal(r.steps, 15);
  assert.equal(d.lots().length, 5);
  assert.ok(d.lots().every((l) => l.stage === "Brokered"));
  assert.deepEqual(d.calls.slice(0, 3), ["mint 1", `factory ${N(1).slice(0, 4)}`, `broker ${N(1).slice(0, 4)}`]);
  assert.equal(d.calls.filter((c) => c.startsWith("mint")).length, 5);
  assert.equal(d.calls.filter((c) => c.startsWith("factory")).length, 5);
  assert.equal(d.calls.filter((c) => c.startsWith("broker")).length, 5);
});

test("resuming from any state continues, never repeats a step, and a finished set does nothing", async () => {
  const d = chain([{ name: N(1), stage: "Brokered" }, { name: N(2), stage: "Processed" }, { name: N(3), stage: "Harvested" }]);
  assert.equal(remainingSteps(d.lots(), 5), 1 + 2 + 2 * 3);
  const r = await runBatch(d, OPTS);
  assert.equal(r.code, 0);
  assert.equal(r.steps, 9);
  assert.equal(d.calls.filter((c) => c.startsWith("mint")).length, 2, "only the missing lots are minted");
  assert.ok(!d.calls.some((c) => c.endsWith(N(1).slice(0, 4)) && !c.startsWith("mint")), "an already Brokered lot is never touched");
  const again = chain(d.lots());
  const r2 = await runBatch(again, OPTS);
  assert.equal(r2.code, 0);
  assert.equal(r2.steps, 0);
  assert.deepEqual(again.calls, []);
  assert.equal(remainingSteps(again.lots(), 5), 0);
});

test("lots beyond the target, or already sold or exported, are left alone", async () => {
  const d = chain([{ name: N(1), stage: "Exported" }, { name: N(2), stage: "Sold" }, { name: N(3), stage: "Brokered" }]);
  const r = await runBatch(d, { ...OPTS, target: 3 });
  assert.equal(r.code, 0);
  assert.deepEqual(d.calls, []);
});

test("a failed step (exit 1) STOPS the batch at once and says it is safe to run again", async () => {
  const d = chain([], { failAt: { call: 2, code: 1 } });
  const r = await runBatch(d, OPTS);
  assert.equal(r.code, 1);
  assert.equal(d.calls.length, 2, "nothing runs after the failure");
  assert.match(r.message, /did not go through.*run this command again/);
});

test("an unconfirmed step (exit 2) STOPS the batch and says to recover first, never to start another step", async () => {
  const d = chain([], { failAt: { call: 3, code: 2 } });
  const r = await runBatch(d, OPTS);
  assert.equal(r.code, 2);
  assert.equal(d.calls.length, 3);
  assert.match(r.message, /Do NOT start another step.*--recover/);
});

test("a lagging indexer is waited for: the next step is planned only after the chain shows the last one", async () => {
  const d = chain([], { lag: 3 });
  const r = await runBatch(d, { ...OPTS, target: 2 });
  assert.equal(r.code, 0);
  assert.equal(d.calls.length, 6, "no step was repeated because of the lag");
  assert.ok(d.sleeps > 0);
});

test("a step that reports success but never shows on chain stops with exit 2 instead of repeating", async () => {
  const d = chain([], { noEffectAt: 1 });
  const r = await runBatch(d, { ...OPTS, progressPolls: 3 });
  assert.equal(r.code, 2);
  assert.equal(d.calls.length, 1);
  assert.match(r.message, /does not show it yet/);
});

test("the step limit stops a runaway loop", async () => {
  const d = chain();
  const r = await runBatch(d, { ...OPTS, maxSteps: 4 });
  assert.equal(r.code, 1);
  assert.equal(r.steps, 4);
  assert.match(r.message, /limit/);
});

// ---- hybrid registry guards ------------------------------------------------------------------------------------------------

const KEY = (c: string) => c.repeat(56);
const dep = (roles: Record<string, string>): Deployment => ({ name: "preprod-demo", manifest: {} as never, script: {} as never, registry: Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, [v]])) as never });

// a real Preprod address and its payment key hash (from the Cardano docs' test vectors would do; here a derived one)
import { deserializeAddress } from "@meshsdk/core";
const ADDR = "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";
const PKH = deserializeAddress(ADDR).pubKeyHash;

test("heldRoles: only the roles whose registered key is a dev wallet's; requireHeld explains the rest", () => {
  const d = dep({ estate: PKH, factory: KEY("a"), broker: KEY("b"), auctioneer: KEY("c"), exporter: KEY("d") });
  const addresses = { estate: ADDR, factory: ADDR, broker: ADDR, auctioneer: ADDR, exporter: "not an address" } as never;
  assert.deepEqual([...heldRoles(d, addresses)], ["estate"]);
  assert.equal(requireHeld(d, "estate", addresses), PKH);
  assert.throws(() => requireHeld(d, "auctioneer", addresses), /the auctioneer is not one of the dev wallets.*Lace/);
  assert.throws(() => requireHeld(d, "exporter", addresses), /not one of the dev wallets/, "an unusable address never counts as held");
});

test("TEATRAIL_DEPLOYMENT selects the deployment; the default and bad names are handled", () => {
  assert.equal(deploymentNameFromEnv({}), "preprod-dev");
  assert.equal(deploymentNameFromEnv({ TEATRAIL_DEPLOYMENT: " preprod-demo " }), "preprod-demo");
  for (const bad of ["../x", "Preprod Demo", "a/b", "-x", ""]) {
    if (bad === "") continue;
    assert.throws(() => deploymentNameFromEnv({ TEATRAIL_DEPLOYMENT: bad }), /plain deployment name/, bad);
  }
});

test("cardano:derive refuses a hybrid registry without --name, and one named preprod-dev (nothing is written)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tt-derive-"));
  fs.mkdirSync(path.join(root, ".secrets"));
  fs.writeFileSync(path.join(root, ".secrets", "dev-wallets.json"), JSON.stringify({ wallets: Object.fromEntries(["estate", "factory", "broker", "auctioneer", "exporter"].map((r) => [r, { address: ADDR }])) }));
  const app = process.cwd();
  const run = (args: string[]) => spawnSync(process.execPath, [path.join(app, "node_modules/tsx/dist/cli.mjs"), path.join(app, "scripts/cardano/derive-deployment.ts"), ...args], { cwd: app, env: { ...process.env, TEATRAIL_SECRETS_ROOT: root }, encoding: "utf8" });
  const before = fs.readdirSync(path.join(app, "..", "deployments")).sort();
  const noName = run(["--dev", "--auctioneer", ADDR]);
  assert.notEqual(noName.status, 0);
  assert.match(noName.stderr, /--name is required when overriding roles/);
  const devName = run(["--dev", "--name", "preprod-dev", "--auctioneer", ADDR]);
  assert.notEqual(devName.status, 0);
  assert.match(devName.stderr, /cannot be named preprod-dev/);
  assert.deepEqual(fs.readdirSync(path.join(app, "..", "deployments")).sort(), before, "no manifest was written");
});

// ---- Lace readiness ----------------------------------------------------------------------------------------------------------

const utxo = (ada: number, tokens = false): UTxO => ({ input: { txHash: N(ada), outputIndex: 0 }, output: { address: ADDR, amount: [{ unit: "lovelace", quantity: String(ada * 1_000_000) }, ...(tokens ? [{ unit: "ab".repeat(30), quantity: "1" }] : [])] } });
const reader = (u: UTxO[]) => ({ addressUtxos: async () => u });

test("checkAddress: ready only with a separate 5-10 tADA collateral and a fee UTxO; every other shape says what to do", async () => {
  assert.equal((await checkAddress(reader([utxo(5), utxo(50)]), "auctioneer", ADDR)).ready, true);
  const one = await checkAddress(reader([utxo(100)]), "auctioneer", ADDR);
  assert.equal(one.ready, false);
  assert.match(one.lines.join("\n"), /no separate collateral UTxO.*Collateral/);
  const none = await checkAddress(reader([]), "exporter", ADDR);
  assert.equal(none.ready, false);
  assert.match(none.lines.join("\n"), /no funds.*faucet/);
  const small = await checkAddress(reader([utxo(5), utxo(2)]), "exporter", ADDR);
  assert.equal(small.ready, false, "a collateral with only a tiny fee UTxO is not enough");
  const tokens = await checkAddress(reader([utxo(5, true), utxo(50, true)]), "exporter", ADDR);
  assert.equal(tokens.ready, false, "UTxOs carrying tokens cannot be collateral or fee inputs");
  const mainnet = await checkAddress(reader([]), "x", "addr1qxy");
  assert.equal(mainnet.ready, false);
  assert.match(mainnet.lines.join("\n"), /not a Preprod address/);
});
