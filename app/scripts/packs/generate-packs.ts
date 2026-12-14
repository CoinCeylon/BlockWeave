// Makes sample pack codes (and QR images) for one lot.
//
//   npm run packs:generate -- --lot <64-hex lot name> --count 5 --base-url https://your-host
//        [--source chain|mock] [--mock-stage Exported] [--batch name] [--out folder]
//
// What it does: creates N random 150-bit codes, stores ONLY their hashes in the pack store (the same folder the
// server reads: see src/lib/packs/paths.ts), and writes the raw codes + QR images to an output folder. That folder
// is the only place the raw codes exist. Print them, put each QR in a pack, and keep the folder private.
//
// --source defaults to chain when NEXT_PUBLIC_DATA_SOURCE=chain (the server then confirms the lot is Exported on
// Cardano), otherwise mock (a labelled specimen pack, with --mock-stage saying which stage the demo lot is at).
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QRCodeSVG } from "qrcode.react";
import { formatPackCode, generatePackCode, hashPackCode } from "../../src/lib/packs/codes";
import { isLiveChain, packsDir } from "../../src/lib/packs/paths";
import { FilePackStore, type MockStage, type PackRecord } from "../../src/lib/packs/store";

const STAGES: MockStage[] = ["Harvested", "Processed", "Brokered", "Sold", "Exported"];

function args(argv: string[]) {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument "${a}"`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
    out[a.slice(2)] = v;
    i++;
  }
  return out;
}

function policyIdOfDeployment(): string {
  const name = process.env.TEATRAIL_DEPLOYMENT?.trim() || "preprod-dev";
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Error("TEATRAIL_DEPLOYMENT must be a plain deployment name.");
  for (const dir of [path.resolve(".."), path.resolve(".")]) {
    const f = path.join(dir, "deployments", `${name}.json`);
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8")).policyId as string;
  }
  throw new Error(`deployments/${name}.json not found (run from app/).`);
}

async function main() {
  const a = args(process.argv.slice(2));
  const lot = (a.lot ?? "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(lot)) throw new Error("--lot must be the lot's 64-character hex name (see /lot/<name> or `npm run cardano:lots`).");
  const count = Number(a.count ?? "5");
  if (!Number.isInteger(count) || count < 1 || count > 500) throw new Error("--count must be a whole number from 1 to 500.");
  const baseUrl = (a["base-url"] ?? "http://localhost:3000").replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+$/.test(baseUrl)) throw new Error("--base-url must look like https://host (no path).");
  const source = (a.source ?? (isLiveChain() ? "chain" : "mock")) as "chain" | "mock";
  if (source !== "chain" && source !== "mock") throw new Error("--source must be chain or mock.");
  if ((source === "chain") !== isLiveChain()) throw new Error(`--source ${source} does not match this environment (NEXT_PUBLIC_DATA_SOURCE ${isLiveChain() ? "= chain" : "is not chain"}); the server would not read this store.`);
  const mockStage = (a["mock-stage"] ?? "Exported") as MockStage;
  if (!STAGES.includes(mockStage)) throw new Error(`--mock-stage must be one of ${STAGES.join(", ")}.`);
  const batch = (a.batch ?? new Date().toISOString().slice(0, 10)).replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 40);

  const store = new FilePackStore(packsDir());
  const policyId = source === "chain" ? policyIdOfDeployment() : undefined;
  const out = path.resolve(a.out ?? path.join("..", ".data", "pack-sheets", `${lot.slice(0, 8)}-${batch}`));
  fs.mkdirSync(out, { recursive: true });

  const made: { code: string; url: string }[] = [];
  for (let i = 0; i < count; i++) {
    const code = generatePackCode();
    const rec: PackRecord = { packHash: hashPackCode(code), lotName: lot, source, batch, createdAt: Date.now(), ...(policyId ? { policyId } : { mockStage }) };
    // register() throws on a hash clash (astronomically unlikely); we would rather stop than reuse a code
    await store.register(rec);
    made.push({ code, url: `${baseUrl}/claim#${code}` });
  }

  const svg = (url: string, size: number) => renderToStaticMarkup(createElement(QRCodeSVG, { value: url, size, level: "M", marginSize: 2, fgColor: "#000000", bgColor: "#ffffff", title: "Pack claim code" }));
  const cells: string[] = [];
  made.forEach((m, i) => {
    const n = String(i + 1).padStart(2, "0");
    fs.writeFileSync(path.join(out, `pack-${n}.svg`), `<?xml version="1.0" encoding="UTF-8"?>\n${svg(m.url, 512)}\n`, { mode: 0o600 });
    cells.push(`<figure><div class="q">${svg(m.url, 200)}</div><figcaption><b>Pack ${n}</b><br/><code>${formatPackCode(m.code)}</code><br/><small>${source === "mock" ? "SPECIMEN (demo data)" : "Lot " + lot.slice(0, 8).toUpperCase()}</small></figcaption></figure>`);
  });
  const html = `<!doctype html><meta charset="utf-8"><title>Pack claim QR codes, lot ${lot.slice(0, 8).toUpperCase()}</title>
<style>body{font-family:system-ui,sans-serif;margin:24px}h1{font-size:18px}p{max-width:60ch}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:20px}figure{margin:0;border:1px dashed #888;padding:12px;text-align:center;break-inside:avoid}.q svg{width:200px;height:200px}code{font-size:13px}</style>
<h1>Pack claim QR codes: lot ${lot.slice(0, 8).toUpperCase()} (${source === "mock" ? "specimen, demo data" : "Cardano"})</h1>
<p><b>Keep this sheet private.</b> Each code is a secret that lets one person register one pack. Put one QR inside each pack (or under a scratch-off seal). This is separate from the public lot passport QR.</p>
<div class="g">${cells.join("")}</div>`;
  fs.writeFileSync(path.join(out, "sheet.html"), html, { mode: 0o600 });
  fs.writeFileSync(path.join(out, "codes.txt"), made.map((m, i) => `Pack ${String(i + 1).padStart(2, "0")}  ${formatPackCode(m.code)}  ${m.url}`).join("\n") + "\n", { mode: 0o600 });

  console.log(`Registered ${count} pack(s) for lot ${lot.slice(0, 8).toUpperCase()} (${source}${source === "mock" ? `, specimen stage ${mockStage}` : ""}).`);
  console.log(`Pack store (hashes only): ${packsDir()}`);
  console.log(`Raw codes and QR images:  ${out}`);
  console.log(`Open ${path.join(out, "sheet.html")} to print. Keep that folder private; it is the only place the raw codes exist.`);
}

main().catch((e) => { console.error(`error: ${(e as Error).message}`); process.exit(1); });
