// Takes a demo deployment to N lots at Brokered, one confirmed step at a time. The chain is the only state: every round
// reads the lots from the chain, advances the first lot that is not yet Brokered (the factory, then the broker), or
// mints a new lot if there are fewer than N. So it can be stopped and re-run at any point and never repeats a step.
//
// Side effects are injected (tests use fakes). The real minting and advancing are the existing CLIs, run as child
// processes, so every transaction goes through the already-tested journal / TTL / verify safety model.
// Safety here: a step that did not finish with exit code 0 STOPS the batch; and after a step succeeds the chain must
// show progress before the next one starts (an indexer that lags is waited for, never assumed).
import type { Stage } from "../../src/lib/types";

export type BatchLot = { name: string; stage: Stage };
export type BatchRole = "factory" | "broker";

export type BatchDeps = {
  listLots(): Promise<BatchLot[]>;
  /** runs the mint CLI; `n` is the 1-based number of the new lot; resolves with its exit code */
  mint(n: number): Promise<number>;
  advance(lotName: string, role: BatchRole): Promise<number>;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
};

export type BatchResult = { code: 0 | 1 | 2; steps: number; lots: BatchLot[]; message: string };

const signature = (lots: BatchLot[]) => lots.map((l) => `${l.name}:${l.stage}`).sort().join("|");
const needsAdvance = (l: BatchLot) => l.stage === "Harvested" || l.stage === "Processed";
const roleFor = (l: BatchLot): BatchRole => (l.stage === "Harvested" ? "factory" : "broker");

/** How many transactions are still needed to have `target` lots at Brokered. */
export function remainingSteps(lots: BatchLot[], target: number): number {
  let n = 0;
  for (const l of lots) n += l.stage === "Harvested" ? 2 : l.stage === "Processed" ? 1 : 0;
  return n + Math.max(0, target - lots.length) * 3;
}

export type BatchOptions = { target: number; maxSteps: number; progressPolls?: number; progressPollMs?: number };

export async function runBatch(deps: BatchDeps, o: BatchOptions): Promise<BatchResult> {
  const { log } = deps;
  const polls = o.progressPolls ?? 12;
  const pollMs = o.progressPollMs ?? 5000;
  let steps = 0;
  for (;;) {
    const lots = await deps.listLots();
    const open = lots.find(needsAdvance);
    if (!open && lots.length >= o.target) {
      return { code: 0, steps, lots, message: `${lots.filter((l) => l.stage === "Brokered").length} lot(s) at Brokered; nothing left to do.` };
    }
    if (steps >= o.maxSteps) return { code: 1, steps, lots, message: `stopped after ${steps} steps (the limit set for this run); run it again to continue` };

    let code: number;
    if (open) {
      const role = roleFor(open);
      log(`\n=== step ${steps + 1}: ${role} moves lot ${open.name.slice(0, 12)}… ${open.stage} -> ${role === "factory" ? "Processed" : "Brokered"} ===`);
      code = await deps.advance(open.name, role);
    } else {
      log(`\n=== step ${steps + 1}: mint lot ${lots.length + 1} of ${o.target} ===`);
      code = await deps.mint(lots.length + 1);
    }
    if (code !== 0) {
      const unconfirmed = code === 2;
      return {
        code: unconfirmed ? 2 : 1, steps, lots,
        message: unconfirmed
          ? "a transaction was submitted but is not confirmed and verified yet. Do NOT start another step: run the same CLI with --recover (mint or advance), then run this command again"
          : "the step did not go through and nothing new was submitted by it; fix what it printed, then run this command again (it continues where it stopped)",
      };
    }
    steps++;

    // the chain must show the step before the next one is planned (the indexer can trail the node)
    const before = signature(lots);
    let after = lots;
    let moved = false;
    for (let i = 0; i < polls; i++) {
      after = await deps.listLots();
      if (signature(after) !== before) { moved = true; break; }
      await deps.sleep(pollMs);
    }
    if (!moved) return { code: 2, steps, lots: after, message: "the step reported success, but the chain does not show it yet. Wait a minute and run this command again; it reads the chain first, so nothing is repeated" };
  }
}
