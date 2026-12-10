// Part B: the full journey in specimen (mock) mode on http://localhost:3200: the same screens and rules, no wallet, no network.
import { session, sleep } from "./lib.mjs";
import path from "node:path";

const OUT = process.argv[2] ?? "out";
const DRY = process.argv.includes("--dry");
const s = await session({ name: "B", baseURL: "http://localhost:3200", outDir: path.resolve(OUT) });
const { page } = s;
const log = (m) => console.log(`[B] ${m}`);
const need = async (text, ms = 15000) => { await page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: ms }); };
const who = async (name, ms = 1200) => {
  const sel = page.locator("header select").first();
  const b = await sel.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 15 });
  await sleep(300);
  await sel.selectOption({ label: name });
  await sleep(ms);
};
const money = (label) => page.getByLabel(label, { exact: false }).first();
const setMoney = async (label, v) => { const l = money(label); await l.scrollIntoViewIfNeeded(); await l.click(); await l.fill(String(v)); await sleep(500); };
const lotCard = () => page.locator("main button", { hasText: "800 kg" }).first();

try {
  await s.go("/", 800);
  await s.cap("TeaTrail · Part B: the full journey in SPECIMEN mode (same screens and contract rules, no wallet, no network)", 4500);
  await s.cap("B1 · Five parties, one rule each. We start as an estate.", 3000);
  await who("Mistvale Estate (demo)");

  // B2 mint
  log("B2 mint");
  await s.go("/estate", 1500);
  await s.cap("B2 · The estate issues a lot passport: Dimbula, BOPF, 800 kg", 2500);
  await page.locator("select").nth(1).selectOption({ label: "Dimbula" }); await sleep(700);
  await s.click('button:has-text("BOPF")', 700);
  await setMoney("Weight", 800);
  await s.type('input[placeholder="e.g. Hand-plucked at 1,800 m"]', "Hand-plucked at 1,600 m", 900);
  await s.click('button:has-text("Mint as")', 1800);
  await s.cap("Minting creates one unique token (on Cardano in the live version). Its origin can never change afterwards.", 3500);

  // B3/B5 checkpoint: wrong party first, then the right one
  log("B3 checkpoint");
  await s.go("/checkpoint", 1500);
  await s.click(lotCard(), 1000);
  await s.cap("B3 · Next step is Processed, which belongs to the factory. Watch what happens if the estate tries to sign it.", 4000);
  await s.type('input[placeholder="e.g. Orthodox rolling, fired 6h"]', "Orthodox rolling, fired 6h", 600);
  await s.click('button:has-text("Sign as Mistvale Estate")', 500);
  const refused = (await page.locator('[data-sonner-toast]').allInnerTexts().catch(() => [])).join(" | ").replace(/\s+/g, " ");
  log("refusal text: " + (refused || "(none)").slice(0, 220));
  if (DRY) await page.screenshot({ path: path.resolve(OUT, "B-refusal.png") });
  if (!refused) throw new Error("the wrong signer was not refused: no refusal message appeared");
  await s.cap("B5 · Refused. " + refused.replace(/^[^A-Za-z]*/, "").slice(0, 150), 4500);
  await who("Mistvale Factory (demo)", 1200);
  await s.click(lotCard(), 800);
  await s.cap("The factory signs Processed", 2500);
  await s.type('input[placeholder="e.g. Orthodox rolling, fired 6h"]', "Orthodox rolling, fired 6h", 600);
  await s.click('button:has-text("Sign as Mistvale Factory")', 1800);
  await s.cap("B4 · Then the broker signs Brokered", 2000);
  await who("Harbourline Brokers (demo)", 1200);
  await s.click(lotCard(), 800);
  await s.type(page.locator('main input[placeholder^="e.g."]').last(), "Received at broker", 600);
  await s.click('button:has-text("Sign as Harbourline")', 1800);
  await s.cap("The lot is now Brokered: ready for the auction", 3000);

  // B6 open auction
  log("B6 auction");
  await s.go("/auction", 1500);
  await who("Demo Auction House", 1000);
  await page.locator("#lot").selectOption({ index: 0 }).catch(() => {});
  const opt = await page.locator("#lot option", { hasText: "800 kg" }).first().getAttribute("value");
  await page.locator("#lot").selectOption(opt); await sleep(900);
  await s.cap("B6 · The auction house opens a sealed-bid auction with a reserve of 1,200 per kg", 3000);
  await setMoney("Reserve price", 1200);
  await s.click('button:has-text("Open auction")', 1800);

  // B7 below-reserve bid
  log("B7 below reserve");
  await who("Bidder A (demo)", 1200);
  await s.cap("B7 · A bid below the reserve is rejected by a zero-knowledge check, without revealing it", 3200);
  await setMoney("Your sealed bid", 1000);
  await s.click('button:has-text("Place sealed bid")', 500);
  const low = (await page.locator('[data-sonner-toast]').allInnerTexts().catch(() => [])).join(" | ").replace(/\s+/g, " ");
  log("below-reserve text: " + (low || "(none)").slice(0, 200));
  if (!/reserve/i.test(low)) throw new Error("the below-reserve bid was not refused");
  await s.cap("Refused by the app: " + low.replace(/^[^A-Za-z]*/, "").slice(0, 140), 3500);

  // B8 bids
  log("B8 bids");
  await s.cap("B8 · Sealed bids: Bidder A bids 1,300", 2200);
  await setMoney("Your sealed bid", 1300);
  await s.click('button:has-text("Place sealed bid")', 1800);
  await who("Bidder B (demo)", 1200);
  await s.cap("Bidder B bids 1,450", 2200);
  await setMoney("Your sealed bid", 1450);
  await s.click('button:has-text("Place sealed bid")', 1800);
  await s.cap("Public view: only hashes. Bid amounts are never shown.", 4000);

  // B9 reveal
  log("B9 reveal");
  await who("Demo Auction House", 1200);
  await s.cap("B9 · The auction house closes bidding and starts the price at 1,600", 3000);
  await setMoney("Start the reveal at", 1600);
  await s.click('button:has-text("Close bidding and start reveal")', 1800);
  await setMoney("Lower the price by", 50);
  for (let i = 0; i < 4; i++) {
    await s.cap(i === 0 ? "The price falls by 50 each step. The first sealed bid that meets it wins, at its own amount." : "Lowering the price…", 1500);
    await s.click('button:has-text("Lower price")', 1800);
    if (await page.getByText(/wins|Closed/i).first().isVisible().catch(() => false) && await page.locator('button:has-text("Write result")').count()) break;
  }
  await need("Write result");
  await s.cap("Bidder B wins at 1,450. Bidder A's 1,300 is never revealed, ever.", 4200);

  // B10 sold
  log("B10 sold");
  await s.cap("B10 · The result becomes the Sold step of the passport (a Cardano transaction in the live version)", 2500);
  await s.click('button:has-text("Write result")', 2200);

  // B11 exported
  log("B11 exported");
  await s.go("/checkpoint", 1500);
  await who("Bluepeak Exports (demo)", 1200);
  await s.click(lotCard(), 800);
  await s.cap("B11 · The exporter signs the last step: Exported", 2500);
  await s.type(page.locator('main input[placeholder^="e.g."]').last(), "Shipped to Hamburg, container TT-0042", 600);
  await s.click('button:has-text("Sign as Bluepeak")', 2200);

  // B12 passport
  log("B12 passport");
  await s.go("/", 1800);
  await s.click('a:has-text("Dimbula")', 2000);
  await need("Endorsements");
  await s.cap("B12 · The finished passport: five signed steps, the sale, and a QR code anyone can scan", 4000);
  await s.scrollTo(450, 2500);
  await s.cap("Winner and winning price are public. The losing bids are nowhere.", 3500);
  await s.scrollTo(1100, 2500);
  await s.scrollTo(0, 1200);
  const final = await page.locator("main").innerText();
  log("passport text check: " + JSON.stringify({ exported: /Exported/i.test(final), five: /5 of 5/i.test(final), bidderB: /Bidder B/i.test(final), price1450: /1,450/.test(final), loser1300: /1,300/.test(final) }));
  if (!/5 of 5/i.test(final) || !/Bidder B/i.test(final) || !/1,450/.test(final)) throw new Error("the finished passport does not show five steps, the winner and the price");
  if (/1,300/.test(final)) throw new Error("the losing bid 1,300 is visible on the passport");
  await s.cap("Specimen run. In the live version these five signatures are Cardano transactions and the losing bids never leave Midnight. Testnets only.", 5000);
} catch (e) {
  console.log("[B] FAILED:", e.message.slice(0, 500));
  console.log((await page.locator("main").innerText().catch(() => "")).slice(0, 900));
  await page.screenshot({ path: path.resolve(OUT, "B-failure.png") }).catch(() => {});
  process.exitCode = 1;
}
const file = DRY ? null : await s.finish("demo-part-B-full-journey");
if (DRY) await page.context().close();
console.log("[B] errors:", s.errors.length ? s.errors.slice(0, 5) : "none");
console.log("[B] video:", file);
process.exit(process.exitCode ?? 0);
