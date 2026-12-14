import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { hashDeviceToken, newDeviceToken } from "../../src/lib/packs/codes";
import { claimPack } from "../../src/lib/packs/service";
import { FilePackStore, PackStoreError } from "../../src/lib/packs/store";
import { files, setup } from "./helpers";

test("simultaneous claims in one process: exactly one wins, all agree on the winner", async () => {
  const t = await setup();
  const devices = Array.from({ length: 40 }, () => hashDeviceToken(newDeviceToken()));
  const results = await Promise.all(devices.map((d) => t.store.claim(t.rec.packHash, d, Date.now())));
  const winners = results.filter((r) => r.won);
  assert.equal(winners.length, 1);
  const winner = winners[0].claim.deviceHash;
  assert.ok(devices.includes(winner));
  for (const r of results) assert.equal(r.claim.deviceHash, winner, "every caller sees the same winning record");
  assert.equal(files(t.dir, "claims").length, 1);
  assert.equal(files(t.dir, "tmp").length, 0);
});

test("simultaneous claims through the service: one claimed_now, the rest registered_elsewhere", async () => {
  const t = await setup();
  const rs = await Promise.all(Array.from({ length: 25 }, () => claimPack(t.deps, t.code, null)));
  const states = rs.map((r) => (r.ok ? r.view.state : "error"));
  assert.equal(states.filter((s) => s === "claimed_now").length, 1);
  assert.equal(states.filter((s) => s === "registered_elsewhere").length, 24);
  assert.equal(rs.filter((r) => r.ok && r.issuedToken).length, 1, "only the winner is given a token");
});

test("simultaneous claims from separate OS processes: exactly one wins", async () => {
  const t = await setup();
  const worker = path.join(__dirname, "claimWorker.ts");
  const startAt = Date.now() + 2500; // everyone waits for this moment, so the claims really collide
  const run = (i: number) =>
    new Promise<{ won?: boolean; winner?: string; error?: string }>((resolve, reject) => {
      const d = hashDeviceToken(`process-${i}-${newDeviceToken()}`.slice(0, 43).padEnd(43, "x"));
      const p = spawn(process.execPath, ["--import", "tsx", worker, t.dir, t.rec.packHash, d, String(startAt)], { cwd: path.join(__dirname, "../.."), stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      p.stdout.on("data", (b) => (out += b));
      p.stderr.on("data", (b) => (err += b));
      p.on("error", reject);
      p.on("close", () => {
        try { resolve(JSON.parse(out.trim().split("\n").pop() ?? "")); } catch { reject(new Error(`worker gave no result: ${err.slice(0, 300)}`)); }
      });
    });
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => run(i)));
  for (const r of results) assert.equal(r.error, undefined);
  assert.equal(results.filter((r) => r.won).length, 1, "exactly one process won");
  assert.equal(new Set(results.map((r) => r.winner)).size, 1, "all processes report the same winner");
  assert.equal(files(t.dir, "claims").length, 1);
});

test("claims survive a restart: a new store object on the same folder sees them", async () => {
  const t = await setup();
  const r = await claimPack(t.deps, t.code, null);
  assert.ok(r.ok && r.issuedToken);
  const reopened = new FilePackStore(t.dir);
  const rec = await reopened.get(t.rec.packHash);
  assert.ok(rec?.claim);
  assert.equal(rec.claim.deviceHash, hashDeviceToken(r.issuedToken));
  const again = await reopened.claim(t.rec.packHash, hashDeviceToken(newDeviceToken()), Date.now());
  assert.equal(again.won, false);
});

test("a pack cannot be registered twice", async () => {
  const t = await setup();
  await assert.rejects(t.store.register(t.rec), PackStoreError);
});

test("a damaged claim file is an error, never 'unclaimed'", async () => {
  const t = await setup();
  fs.writeFileSync(path.join(t.dir, "claims", `${t.rec.packHash}.json`), "{not json");
  await assert.rejects(t.store.get(t.rec.packHash), PackStoreError);
  await assert.rejects(t.store.claim(t.rec.packHash, hashDeviceToken(newDeviceToken()), 1), PackStoreError);
  await assert.rejects(claimPack(t.deps, t.code, null), PackStoreError);
});

test("hashes are validated, so a path cannot be smuggled into the store", async () => {
  const t = await setup();
  for (const bad of ["../x", "a/b", "", "Z".repeat(64), "a".repeat(63)]) {
    await assert.rejects(t.store.get(bad), PackStoreError);
    await assert.rejects(t.store.claim(bad, hashDeviceToken(newDeviceToken()), 1), PackStoreError);
  }
});
