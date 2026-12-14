import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { generatePackCode, hashDeviceToken } from "../../src/lib/packs/codes";
import { claimPack, packStatus } from "../../src/lib/packs/service";
import { LOT, files, setup } from "./helpers";

test("first successful claim registers the pack and issues a device token", async () => {
  const t = await setup();
  const r = await claimPack(t.deps, t.code, null);
  assert.ok(r.ok);
  assert.equal(r.view.state, "claimed_now");
  assert.equal(r.view.lotName, LOT);
  assert.ok(r.issuedToken && r.issuedToken.length === 43);
  assert.ok(r.view.claimedAt);
});

test("the same browser later sees 'registered here', and gets no new token", async () => {
  const t = await setup();
  const first = await claimPack(t.deps, t.code, null);
  assert.ok(first.ok && first.issuedToken);
  const status = await packStatus(t.deps, t.code, first.issuedToken);
  assert.ok(status.ok);
  assert.equal(status.view.state, "registered_here");
  const again = await claimPack(t.deps, t.code, first.issuedToken);
  assert.ok(again.ok);
  assert.equal(again.view.state, "registered_here");
  assert.equal(again.issuedToken, undefined);
  assert.equal(files(t.dir, "claims").length, 1);
});

test("a second browser is told it was registered elsewhere, with the date, and its claim changes nothing", async () => {
  const t = await setup();
  const first = await claimPack(t.deps, t.code, null);
  assert.ok(first.ok && first.view.claimedAt);
  const other = await claimPack(t.deps, t.code, null);
  assert.ok(other.ok);
  assert.equal(other.view.state, "registered_elsewhere");
  assert.equal(other.view.claimedAt, first.view.claimedAt);
  assert.equal(other.issuedToken, undefined, "a losing browser is not given a token");
  const seen = await packStatus(t.deps, t.code, null);
  assert.ok(seen.ok && seen.view.state === "registered_elsewhere");
  // a different valid-looking token is also "elsewhere"
  const forged = await packStatus(t.deps, t.code, "A".repeat(43));
  assert.ok(forged.ok && forged.view.state === "registered_elsewhere");
});

test("one browser keeps one identity across several packs", async () => {
  const t = await setup();
  const code2 = generatePackCode();
  const { hashPackCode } = await import("../../src/lib/packs/codes");
  await t.store.register({ ...t.rec, packHash: hashPackCode(code2) });
  const a = await claimPack(t.deps, t.code, null);
  assert.ok(a.ok && a.issuedToken);
  const b = await claimPack(t.deps, code2, a.issuedToken);
  assert.ok(b.ok);
  assert.equal(b.view.state, "claimed_now");
  assert.equal(b.issuedToken, undefined, "the browser's existing token is reused, not replaced");
  const c1 = JSON.parse(fs.readFileSync(path.join(t.dir, "claims", files(t.dir, "claims")[0]), "utf8"));
  const c2 = JSON.parse(fs.readFileSync(path.join(t.dir, "claims", files(t.dir, "claims")[1]), "utf8"));
  assert.equal(c1.deviceHash, c2.deviceHash);
});

test("a pack whose lot is not yet Exported cannot be claimed, and nothing is written", async () => {
  const t = await setup({ exported: false });
  const r = await claimPack(t.deps, t.code, null);
  assert.ok(r.ok);
  assert.equal(r.view.state, "not_ready");
  assert.match(r.view.reason ?? "", /not been exported/);
  assert.equal(r.issuedToken, undefined);
  assert.equal(files(t.dir, "claims").length, 0);
  // once the lot is Exported (checked server-side again), the same pack can be claimed
  t.lots.state.answer = { exported: true };
  const later = await claimPack(t.deps, t.code, null);
  assert.ok(later.ok && later.view.state === "claimed_now");
});

test("if the lot cannot be checked, the claim fails closed and nothing is written", async () => {
  const t = await setup();
  t.lots.state.fail = true;
  await assert.rejects(claimPack(t.deps, t.code, null));
  await assert.rejects(packStatus(t.deps, t.code, null));
  assert.equal(files(t.dir, "claims").length, 0);
});

test("invalid and unknown codes are refused without touching the store or the chain", async () => {
  const t = await setup();
  for (const bad of ["", "nope", 7, null, "A".repeat(31)]) {
    const r = await claimPack(t.deps, bad, null);
    assert.deepEqual(r, { ok: false, error: "invalid_code" });
  }
  const unknown = await claimPack(t.deps, generatePackCode(), null);
  assert.deepEqual(unknown, { ok: false, error: "unknown_pack" });
  assert.equal(t.lots.state.calls, 0);
  assert.equal(files(t.dir, "claims").length, 0);
});

test("looking at a pack (page load) never claims it, however many times", async () => {
  const t = await setup();
  for (let i = 0; i < 5; i++) {
    const r = await packStatus(t.deps, t.code, null);
    assert.ok(r.ok);
    assert.equal(r.view.state, "claimable");
    assert.equal(r.issuedToken, undefined);
  }
  assert.equal(files(t.dir, "claims").length, 0);
  const after = await claimPack(t.deps, t.code, null);
  assert.ok(after.ok && after.view.state === "claimed_now", "the first TAP is still the first claim");
});

test("specimen packs are labelled as specimens in every state", async () => {
  const t = await setup({ source: "mock" });
  const s = await packStatus(t.deps, t.code, null);
  assert.ok(s.ok && s.view.specimen);
  const c = await claimPack(t.deps, t.code, null);
  assert.ok(c.ok && c.view.specimen);
});

test("only hashes reach the disk: no raw code, no raw device token", async () => {
  const t = await setup();
  const r = await claimPack(t.deps, t.code, null);
  assert.ok(r.ok && r.issuedToken);
  const all: string[] = [];
  for (const sub of ["packs", "claims", "tmp"]) for (const f of files(t.dir, sub)) all.push(f, fs.readFileSync(path.join(t.dir, sub, f), "utf8"));
  const blob = all.join("\n");
  assert.ok(!blob.includes(t.code), "raw pack code is not on disk");
  assert.ok(!blob.includes(r.issuedToken), "raw device token is not on disk");
  assert.ok(blob.includes(hashDeviceToken(r.issuedToken)), "its hash is");
  assert.equal(files(t.dir, "tmp").length, 0, "no temporary files are left behind");
});

test("the wording never claims the tea is guaranteed genuine", async () => {
  const src = fs.readFileSync(path.join(__dirname, "../../src/app/claim/page.tsx"), "utf8");
  assert.ok(!/guarantee[sd]? (genuine|authentic)|100% (real|genuine|authentic)|is genuine\b/i.test(src.replace(/does not prove the tea inside is genuine/i, "")));
  assert.match(src, /may be copied or resold/);
  assert.match(src, /Registered to this device/);
  assert.match(src, /Already registered/);
});
