import test from "node:test";
import assert from "node:assert/strict";
import { MeshWallet, type UTxO } from "@meshsdk/core";
import { buildAndSignFundingTx } from "../../scripts/cardano/fundingTx";

// Throwaway in-memory wallets: never persisted, never funded, offline.
const mk = async () => {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  return { w, addr: await w.getChangeAddress() };
};
const utxo = (address: string, ada: number, i = 0): UTxO => ({
  input: { txHash: "ab".repeat(32), outputIndex: i },
  output: { address, amount: [{ unit: "lovelace", quantity: String(ada * 1_000_000) }] },
});

test("builds, signs and balances a batched transfer offline", async () => {
  const donor = await mk(), a = await mk(), b = await mk();
  const r = await buildAndSignFundingTx({
    wallet: donor.w, fromAddress: donor.addr, utxos: [utxo(donor.addr, 100)],
    outputs: [{ address: a.addr, lovelace: 15_000_000n }, { address: b.addr, lovelace: 15_000_000n }],
  });
  assert.match(r.txHash, /^[0-9a-f]{64}$/);
  assert.ok(r.fee > 150_000n && r.fee < 300_000n, `fee ${r.fee}`);
  assert.equal(r.changeLovelace + r.fee + 30_000_000n, 100_000_000n, "inputs = outputs + change + fee");
  assert.ok(r.signedTx.length > 0);
});

test("spends across several small UTxOs when one is not enough", async () => {
  const donor = await mk(), a = await mk();
  const r = await buildAndSignFundingTx({
    wallet: donor.w, fromAddress: donor.addr, utxos: [utxo(donor.addr, 10, 0), utxo(donor.addr, 10, 1)],
    outputs: [{ address: a.addr, lovelace: 15_000_000n }],
  });
  assert.equal(r.changeLovelace + r.fee + 15_000_000n, 20_000_000n);
});

test("fails cleanly when the donor cannot afford the outputs", async () => {
  const donor = await mk(), a = await mk();
  await assert.rejects(buildAndSignFundingTx({
    wallet: donor.w, fromAddress: donor.addr, utxos: [utxo(donor.addr, 5)],
    outputs: [{ address: a.addr, lovelace: 15_000_000n }],
  }));
});

test("refuses empty plans and empty wallets", async () => {
  const donor = await mk();
  await assert.rejects(buildAndSignFundingTx({ wallet: donor.w, fromAddress: donor.addr, utxos: [utxo(donor.addr, 50)], outputs: [] }), /no outputs/);
  await assert.rejects(buildAndSignFundingTx({ wallet: donor.w, fromAddress: donor.addr, utxos: [], outputs: [{ address: donor.addr, lovelace: 5_000_000n }] }), /no UTxOs/);
});
