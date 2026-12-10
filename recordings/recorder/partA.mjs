// Part A: real Cardano Preprod data (app on http://localhost:3100, chain mode, deployment preprod-demo).
// The only simulated piece is a test wallet that shows the signing request and DECLINES it: nothing is ever signed or sent.
import { session, sleep } from "./lib.mjs";
import path from "node:path";

const OUT = process.argv[2] ?? "out";
const DRY = process.argv.includes("--dry");
const LOT = "f99eb2958674835010c2ae4a4618621cc04627bb9603c69a8d8e564f6a1ad43d";
const EST_HEX = "004021d3c8891f2746df715f8aa712a170b9d9794cdec955ef42f7e3379d64aa1b80620ce0815b96363bef7d847fad34fd7e20d5453cd68160"; // public estate address

const WALLET = `
window.__signRequests = [];
window.cardano = { testwallet: { name: "Test wallet (declines to sign)", enable: async () => ({
  getNetworkId: async () => 0,
  getChangeAddress: async () => "${EST_HEX}",
  signTx: async (tx) => { window.__signRequests.push(tx.length); await new Promise(r => setTimeout(r, 2500)); throw { code: 2, info: "declined" }; } }),
  isEnabled: async () => false } };`;

const s = await session({ name: "A", baseURL: "http://localhost:3100", outDir: path.resolve(OUT), initScripts: [WALLET] });
const { page } = s;
const log = (m) => console.log(`[A] ${m}`);
const need = async (text, ms = 30000) => { await page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: ms }); };

try {
  // title card
  await s.go("/", 800);
  await s.cap("TeaTrail · Part A: REAL data from Cardano Preprod (deployment preprod-demo)", 3500);

  // A1 home
  log("A1 home");
  await need("lots on the register");
  await s.cap("A1 · Five real lots on the register, read live from Cardano Preprod", 3500);

  // A2 check a lot
  log("A2 check passport");
  await s.cap("A2 · Anyone can check a lot: no account needed", 1200);
  await s.type('input[placeholder="Paste a lot ID"]', LOT, 800);
  await s.click('button:has-text("Check passport")', 1500);
  await need("Endorsements");

  // A3 passport
  log("A3 passport");
  await s.cap("A3 · Three signed steps, each by a different registered key. Sold and Exported still wait.", 3500);
  await s.scrollTo(520, 2500);
  await s.cap("Every step is a Cardano transaction with its own explorer link: nobody can edit it", 3500);
  await s.scrollTo(1100, 2500);
  await s.scrollTo(0, 1500);

  // A4 estate + test wallet
  log("A4 estate");
  await s.go("/estate", 1800);
  await s.cap("A4 · Estate page: only the registered estate wallet can mint a lot", 3000);
  await s.click('button:has-text("Connect Test wallet")', 1800);
  await need("Estate");
  await s.cap("The server recognises the wallet's address as the registered Estate", 3200);
  await s.click('button:has-text("Mint with my wallet")', 600);
  await s.cap("The server builds a real unsigned transaction from the wallet's UTxOs; the wallet is asked to sign…", 3800);
  await need("Nothing was sent", 25000);
  await s.cap("…the wallet declines: nothing was signed, nothing was sent. The app never holds a key.", 4200);

  // A5 checkpoint
  log("A5 checkpoint");
  await s.go("/checkpoint", 2200);
  await s.cap("A5 · Checkpoint: every lot has a short code. Next step is Sold, signed by the auction house.", 3800);
  const cards = page.locator('main button:has-text("Brokered")');
  const n = await cards.count();
  for (let i = 1; i < Math.min(n, 3); i++) { await s.click(cards.nth(i), 1500); }
  await s.cap("The contract only accepts the right role, in the right order", 3200);

  // A6 auction
  log("A6 auction");
  await s.go("/auction", 2500);
  await s.cap("A6 · Auction page: a lot appears here once the broker has signed it (stage Brokered)", 3800);
  await need("What the world sees");
  await s.cap("The sealed-bid auction itself runs on Midnight; its result is checked before Sold is written", 4200);

  await s.cap("End of Part A · real chain data, signing declined, nothing sent", 3000);
} catch (e) {
  console.log("[A] FAILED:", e.message.split("\n")[0]);
  await page.screenshot({ path: path.resolve(OUT, "A-failure.png") }).catch(() => {});
  process.exitCode = 1;
}
const file = DRY ? null : await s.finish("demo-part-A-real-preprod");
if (DRY) { await s.page.context().close(); }
console.log("[A] errors:", s.errors.length ? s.errors.slice(0, 5) : "none");
console.log("[A] video:", file);
process.exit(process.exitCode ?? 0);
