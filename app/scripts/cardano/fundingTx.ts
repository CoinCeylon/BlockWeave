// Builds and signs ONE batched ADA transfer from a dev wallet. Does not submit.
import { MeshTxBuilder, resolveTxHash, type IFetcher, type ISubmitter, type MeshWallet, type UTxO } from "@meshsdk/core";

export type FundingOutput = { address: string; lovelace: bigint };

export type SignedFunding = {
  signedTx: string;
  txHash: string;
  fee: bigint;
  changeLovelace: bigint;
};

export async function buildAndSignFundingTx(args: {
  wallet: MeshWallet;
  fromAddress: string;
  utxos: UTxO[];
  outputs: FundingOutput[];
  fetcher?: IFetcher;
  submitter?: ISubmitter;
}): Promise<SignedFunding> {
  const { wallet, fromAddress, utxos, outputs } = args;
  if (outputs.length === 0) throw new Error("no outputs to fund");
  if (utxos.length === 0) throw new Error(`no UTxOs at ${fromAddress}`);

  const builder = new MeshTxBuilder({ fetcher: args.fetcher, submitter: args.submitter });
  builder.setNetwork("preprod");
  for (const o of outputs) builder.txOut(o.address, [{ unit: "lovelace", quantity: o.lovelace.toString() }]);
  const unsigned = await builder.changeAddress(fromAddress).selectUtxosFrom(utxos).complete();

  // Defence in depth: the built tx must contain exactly our outputs plus change back to the donor.
  const body = builder.meshTxBuilderBody;
  const built = body.outputs;
  const allowed = new Set([fromAddress, ...outputs.map((o) => o.address)]);
  if (built.some((o) => !allowed.has(o.address))) throw new Error("built transaction pays an unexpected address; aborting");
  outputs.forEach((o, i) => {
    const b = built[i];
    const ada = b?.amount.find((a) => a.unit === "lovelace")?.quantity;
    if (!b || b.address !== o.address || BigInt(ada ?? "0") !== o.lovelace || b.amount.length !== 1)
      throw new Error(`built output ${i} does not match the plan; aborting`);
  });
  const change = built.slice(outputs.length);
  if (change.some((c) => c.address !== fromAddress)) throw new Error("change does not return to the donor; aborting");

  const signedTx = await wallet.signTx(unsigned);
  const txHash = resolveTxHash(signedTx);
  if (txHash !== resolveTxHash(unsigned)) throw new Error("signing changed the transaction body; aborting");
  const changeLovelace = change.reduce((s, c) => s + BigInt(c.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
  return { signedTx, txHash, fee: BigInt(body.fee ?? "0"), changeLovelace };
}
