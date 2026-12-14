// Child process used by store.test.ts: waits for a shared start time, then tries to claim one pack.
import { FilePackStore } from "../../src/lib/packs/store";

const [dir, packHash, deviceHash, startAt] = process.argv.slice(2);
(async () => {
  const store = new FilePackStore(dir);
  while (Date.now() < Number(startAt)) await new Promise((r) => setTimeout(r, 1));
  const r = await store.claim(packHash, deviceHash, Date.now());
  console.log(JSON.stringify({ won: r.won, winner: r.claim.deviceHash }));
})().catch((e) => { console.log(JSON.stringify({ error: String(e) })); process.exit(1); });
