// Shared helpers for the recorded demo runs: a captioned, cursor-visible, human-paced Chrome session that records video.
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

export const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const OVERLAY = `
(() => {
  const mount = () => {
    if (document.getElementById('__cap')) return;
    const cap = document.createElement('div');
    cap.id = '__cap';
    cap.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);max-width:78%;z-index:2147483647;background:rgba(20,22,20,.92);color:#fff;font:600 17px/1.35 system-ui,Segoe UI,sans-serif;padding:11px 20px;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.35);pointer-events:none;text-align:center;display:none';
    document.documentElement.appendChild(cap);
    const dot = document.createElement('div');
    dot.id = '__dot';
    dot.style.cssText = 'position:fixed;left:-50px;top:-50px;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(224,120,30,.55);border:2px solid #e0781e;z-index:2147483647;pointer-events:none;transition:transform .12s';
    document.documentElement.appendChild(dot);
    addEventListener('mousemove', (e) => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => { dot.style.transform = 'scale(.6)'; }, true);
    addEventListener('mouseup', () => { dot.style.transform = 'scale(1)'; }, true);
    const t = sessionStorage.getItem('__captext');
    if (t) { cap.textContent = t; cap.style.display = 'block'; }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();`;

export async function session({ name, baseURL, outDir, initScripts = [] }) {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--force-device-scale-factor=1"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, baseURL, recordVideo: { dir: outDir, size: { width: 1280, height: 720 } } });
  await context.addInitScript(OVERLAY);
  for (const s of initScripts) await context.addInitScript(s);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text().slice(0, 200)}`); });

  const api = {
    page, errors,
    /** show a caption (survives navigation) */
    async cap(text, ms = 0) {
      await page.evaluate((t) => { sessionStorage.setItem("__captext", t); const c = document.getElementById("__cap"); if (c) { c.textContent = t; c.style.display = t ? "block" : "none"; } }, text).catch(() => {});
      if (ms) await sleep(ms);
    },
    async go(url, ms = 1500) { await page.goto(url, { waitUntil: "domcontentloaded" }); await sleep(ms); },
    /** move the visible cursor to the element, then click it */
    async click(loc, ms = 900) {
      const l = typeof loc === "string" ? page.locator(loc).first() : loc.first();
      await l.waitFor({ state: "visible", timeout: 20000 });
      await l.scrollIntoViewIfNeeded();
      const b = await l.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 18 });
      await sleep(250);
      await l.click();
      await sleep(ms);
    },
    async type(loc, text, ms = 700) {
      const l = typeof loc === "string" ? page.locator(loc).first() : loc.first();
      await l.waitFor({ state: "visible", timeout: 20000 });
      const b = await l.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 15 });
      await l.click();
      await l.fill("");
      await l.pressSequentially(text, { delay: 35 });
      await sleep(ms);
    },
    async scrollTo(y, ms = 1200) { await page.evaluate((yy) => window.scrollTo({ top: yy, behavior: "smooth" }), y); await sleep(ms); },
    async finish(label) {
      await sleep(1500);
      const video = page.video();
      await context.close();
      const file = path.join(outDir, `${label}.webm`);
      await video.saveAs(file);
      await browser.close();
      return file;
    },
  };
  return api;
}
