import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mintJournalFile, preparePendingFile, readJson, writeJsonAtomic } from "../../scripts/cardano/journal";
import { assertRoleAddress, loadDeployment } from "../../scripts/cardano/context";
import { deploymentsDir } from "../../scripts/cardano/paths";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "bw-journal-"));

test("missing journal reads as empty; write then read round-trips", () => {
  const f = path.join(tmp(), "j.json");
  const j = mintJournalFile(f);
  assert.deepEqual(j.read(), { entries: [] });
  j.write({ entries: [{ txHash: "ab" } as never] });
  assert.equal(j.read().entries[0].txHash, "ab");
});

test("writes are atomic: no temp files are left behind", () => {
  const dir = tmp();
  const f = path.join(dir, "j.json");
  writeJsonAtomic(f, { a: 1 });
  writeJsonAtomic(f, { a: 2 });
  assert.deepEqual(fs.readdirSync(dir), ["j.json"]);
  assert.deepEqual(readJson(f, null), { a: 2 });
});

test("a corrupt journal is an error and is left untouched (never reset to empty)", () => {
  const f = path.join(tmp(), "j.json");
  fs.writeFileSync(f, "{ not json");
  assert.throws(() => mintJournalFile(f).read(), /recovery record/);
  assert.equal(fs.readFileSync(f, "utf8"), "{ not json");
  fs.writeFileSync(f, JSON.stringify({ nope: true }));
  assert.throws(() => mintJournalFile(f).read(), /unexpected shape/);
});

test("prepare-pending file round-trips and defaults to empty", () => {
  const f = path.join(tmp(), "p.json");
  const p = preparePendingFile(f);
  assert.deepEqual(p.read(), {});
  p.write({ estate: "ab".repeat(32) });
  assert.equal(p.read().estate, "ab".repeat(32));
});

// ---- deployment consistency ---------------------------------------------------------------------

const real = path.join(deploymentsDir(), "preprod-dev.json");
const haveReal = fs.existsSync(real);

test("the real preprod-dev manifest is consistent with the blueprint and registry", { skip: !haveReal && "deployments/preprod-dev.json not present" }, () => {
  const d = loadDeployment("preprod-dev");
  assert.equal(d.script.policyId, d.manifest.policyId);
  assert.equal(d.script.scriptAddress, d.manifest.scriptAddress);
});

test("a tampered manifest is refused with a specific reason", { skip: !haveReal && "deployments/preprod-dev.json not present" }, () => {
  const name = `__tampered-${process.pid}`;
  const file = path.join(deploymentsDir(), `${name}.json`);
  const m = JSON.parse(fs.readFileSync(real, "utf8"));
  try {
    fs.writeFileSync(file, JSON.stringify({ ...m, policyId: "00".repeat(28) }));
    assert.throws(() => loadDeployment(name), /policy id: manifest/);
    fs.writeFileSync(file, JSON.stringify({ ...m, scriptAddress: "addr_test1wrong" }));
    assert.throws(() => loadDeployment(name), /script address: manifest/);
    fs.writeFileSync(file, JSON.stringify({ ...m, roles: { ...m.roles, estate: m.roles.factory } }));
    assert.throws(() => loadDeployment(name), /used for both|inconsistent/);
    fs.writeFileSync(file, JSON.stringify({ ...m, network: "mainnet" }));
    assert.throws(() => loadDeployment(name), /not preprod/);
  } finally {
    fs.rmSync(file, { force: true });
  }
  assert.throws(() => loadDeployment("does-not-exist"), /not found/);
});

test("a wallet address that does not carry the registered role key is refused", { skip: !haveReal && "deployments/preprod-dev.json not present" }, () => {
  const d = loadDeployment("preprod-dev");
  // the factory's address is not the estate's
  const factoryAddr = "addr_test1qpf5ujw8nk82kgv8m98jwezkvad6p26huv2d9v03v565c0734jkj6vs94l9m6p248y9xgs4x78jhtw6flmj7ttzevj7qj9wuhk";
  assert.throws(() => assertRoleAddress(d, "estate", factoryAddr), /does not carry/);
});
