// Connects the v2 step runner to the real world for mint-v2 and advance-v2. The build step reuses the SAME prepare
// functions the server routes use (so the proof exercises the shipped code path), but into a scratch store: the
// public record is only written to the real store after the typed confirmation, and before signing.
import { randomBytes } from "node:crypto";
import type { RoleName } from "../../src/lib/cardano/script";
import { roleForStage } from "../../src/lib/cardano/advanceTx";
import { readLotUtxoV2 } from "../../src/lib/cardano/v2/advanceTx";
import { prepareAdvanceV2, prepareMintV2, type PreparedTxV2, type TxContextV2 } from "../../src/lib/cardano/v2/chainTx";
import { demoNextGroup, demoOrigin } from "../../src/lib/cardano/v2/demoData";
import { groupToWire, type CheckpointEnvelopeV2 } from "../../src/lib/cardano/v2/envelope";
import { MemoryPayloadStore } from "../../src/lib/cardano/v2/payloadStore";
import { logLine, signWith, sleepMs, stepJournalFile, typedConfirm, verifyOnChain, type ContextV2 } from "./contextV2";
import type { StepDeps, StepPlan } from "./stepRunnerV2";

function scratchContext(ctx: ContextV2, store: MemoryPayloadStore): TxContextV2 {
  return {
    policyId: ctx.cfg.policyId, scriptAddress: ctx.cfg.scriptAddress, appliedCode: ctx.appliedCode, roleKeys: ctx.cfg.roles,
    evaluator: ctx.evaluator, secret: randomBytes(16).toString("hex"), store,
  };
}

async function toPlan(prepared: PreparedTxV2, scratch: MemoryPayloadStore): Promise<StepPlan> {
  const envelope = (await scratch.get(prepared.digest)) as CheckpointEnvelopeV2 | null;
  if (!envelope) throw new Error("internal: the prepared record is missing from the scratch store");
  const ada = (l: string) => `${(Number(l) / 1e6).toFixed(2)} tADA`;
  return {
    kind: prepared.kind, txHash: prepared.txHash, unsignedTx: prepared.unsignedTx, lotName: prepared.lotName, toStage: prepared.toStage,
    ttlSlot: prepared.ttlSlot, digest: prepared.digest, envelope,
    // the prepare function says "is stored" because on the server it already is; here the store happens after your confirmation
    lines: [...prepared.summary.map((l) => l.replace(" is stored and its fingerprint", " will be stored (after you confirm, before signing) and its fingerprint")),`Locked at the script: ${ada(prepared.lockedLovelace)}   Fee: ${ada(prepared.feeLovelace)}   signer: the ${prepared.role} wallet`],
  };
}

/** Everything except `build` and the role to sign with. */
function commonDeps(ctx: ContextV2, roleRef: { role: RoleName }): Omit<StepDeps, "build"> {
  return {
    storePut: (env) => ctx.store.put(env),
    sign: (unsignedTx, expected) => signWith(ctx, roleRef.role, unsignedTx, expected),
    submit: (tx) => ctx.reader.submitTx(tx),
    tip: () => ctx.reader.tip(),
    txDetail: (h) => ctx.reader.txDetail(h),
    verify: async (e) => verifyOnChain(ctx, e.lotName, { stage: e.stage, digest: e.digest, txHash: e.txHash }),
    journal: stepJournalFile(),
    confirm: typedConfirm,
    log: logLine,
    sleep: sleepMs,
    now: () => new Date().toISOString(),
  };
}

export function mintDeps(ctx: ContextV2, a: { lotId: string; harvestDate: string; greenLeafKg?: number }): StepDeps {
  const roleRef = { role: "estate" as RoleName };
  return {
    ...commonDeps(ctx, roleRef),
    async build() {
      const over = a.greenLeafKg !== undefined ? { greenLeafWeightG: BigInt(Math.round(a.greenLeafKg * 1000)) } : {};
      const origin = demoOrigin(a.lotId, a.harvestDate, over);
      const scratch = new MemoryPayloadStore();
      const prepared = await prepareMintV2(ctx.reader, scratchContext(ctx, scratch), {
        address: ctx.addresses.estate,
        lot: { lotId: a.lotId, origin: groupToWire("Harvested", origin), eventAt: new Date().toISOString() },
      });
      return toPlan(prepared, scratch);
    },
  };
}

export function advanceDeps(ctx: ContextV2, a: { lotName: string }): StepDeps {
  const roleRef = { role: "factory" as RoleName };
  return {
    ...commonDeps(ctx, roleRef),
    async build() {
      const holders = await ctx.reader.addressUtxosWithAsset(ctx.cfg.scriptAddress, ctx.cfg.policyId + a.lotName);
      if (holders.length !== 1) throw new Error(`expected exactly one UTxO holding lot ${a.lotName.slice(0, 12)}…, found ${holders.length}`);
      const { datum } = readLotUtxoV2(holders[0], ctx.cfg.policyId, ctx.cfg.scriptAddress);
      const next = await demoNextGroup(datum);
      if (!next) throw new Error(`lot ${datum.lotId} is already ${datum.stage}: nothing can follow the final stage`);
      roleRef.role = roleForStage(next.stage) as RoleName;
      const scratch = new MemoryPayloadStore();
      const prepared = await prepareAdvanceV2(ctx.reader, scratchContext(ctx, scratch), {
        address: ctx.addresses[roleRef.role], lotName: a.lotName, group: groupToWire(next.stage, next.group), eventAt: new Date().toISOString(),
      });
      return toPlan(prepared, scratch);
    },
  };
}
