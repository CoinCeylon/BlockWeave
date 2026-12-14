import assert from "node:assert/strict";
import test from "node:test";
import { claimHandler, statusHandler } from "../../src/lib/packs/handlers";
import { createRateLimiter } from "../../src/lib/packs/rateLimit";
import { files, setup } from "./helpers";

const HOST = "tea.example";
const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://${HOST}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: HOST, origin: `https://${HOST}`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

async function rig(opts: Parameters<typeof setup>[0] = {}, limit = 100) {
  const t = await setup(opts);
  const o = { deps: t.deps, limiter: createRateLimiter({ limit, windowMs: 60_000 }) };
  return { ...t, o, claim: (b: unknown, h?: Record<string, string>) => claimHandler(post("/api/packs/claim", b, h), o), status: (b: unknown, h?: Record<string, string>) => statusHandler(post("/api/packs/status", b, h), o) };
}

/** Browser behaviour: keeps the cookie a response sets and sends it back. */
const jar = () => {
  let cookie = "";
  return {
    take(res: Response) { const sc = res.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0]; },
    header: (): Record<string, string> => (cookie ? { cookie } : {}),
  };
};

test("page load without a tap: status never claims; only the claim POST does", async () => {
  const r = await rig();
  for (let i = 0; i < 3; i++) {
    const res = await r.status({ code: r.code });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).state, "claimable");
    assert.equal(res.headers.get("set-cookie"), null, "looking sets no cookie");
  }
  assert.equal(files(r.dir, "claims").length, 0);
});

test("claim route: first tap registers and sets an HttpOnly, Secure, SameSite=Lax, long-lived cookie", async () => {
  const r = await rig();
  const res = await r.claim({ code: r.code });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.state, "claimed_now");
  const sc = res.headers.get("set-cookie") ?? "";
  assert.match(sc, /^teatrail_device=[A-Za-z0-9_-]{43};/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /Secure/);
  assert.match(sc, /SameSite=Lax/);
  assert.match(sc, /Path=\//);
  const maxAge = Number(/Max-Age=(\d+)/.exec(sc)?.[1]);
  assert.ok(maxAge >= 60 * 60 * 24 * 365, "about a year or more");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.ok(!JSON.stringify(body).includes(sc.split(";")[0].split("=")[1]), "the token is never in the body");
});

test("same browser (cookie) sees 'registered_here'; another browser sees 'registered_elsewhere'", async () => {
  const r = await rig();
  const a = jar();
  const first = await r.claim({ code: r.code }, a.header());
  a.take(first);
  assert.equal((await first.json()).state, "claimed_now");

  const again = await r.claim({ code: r.code }, a.header());
  const sameBody = await again.json();
  assert.equal(sameBody.state, "registered_here");
  assert.equal(again.headers.get("set-cookie"), null);
  assert.equal((await (await r.status({ code: r.code }, a.header())).json()).state, "registered_here");

  const b = jar(); // a different browser: no cookie
  const other = await r.claim({ code: r.code }, b.header());
  const otherBody = await other.json();
  assert.equal(otherBody.state, "registered_elsewhere");
  assert.equal(other.headers.get("set-cookie"), null);
  assert.equal(otherBody.claimedAt, sameBody.claimedAt);
  assert.equal(otherBody.lotName, sameBody.lotName, "the lot passport link is still available");
});

test("lot not yet Exported: the route says so and registers nothing", async () => {
  const r = await rig({ exported: false });
  const res = await r.claim({ code: r.code });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.state, "not_ready");
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(files(r.dir, "claims").length, 0);
});

test("invalid, unknown and malformed requests", async () => {
  const r = await rig();
  assert.equal((await r.claim({ code: "nope" })).status, 400);
  assert.equal((await r.claim({ code: 5 })).status, 400);
  assert.equal((await r.claim({})).status, 400);
  assert.equal((await r.claim("not json")).status, 400);
  assert.equal((await r.claim("[1]")).status, 400);
  assert.equal((await r.claim(JSON.stringify({ code: "A".repeat(2000) }))).status, 400, "oversize body");
  const wrongType = await claimHandler(new Request(`https://${HOST}/api/packs/claim`, { method: "POST", headers: { "content-type": "text/plain", host: HOST }, body: JSON.stringify({ code: r.code }) }), r.o);
  assert.equal(wrongType.status, 400);
  const unknown = await r.claim({ code: "A".repeat(30) });
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error, "unknown_pack");
  assert.equal(files(r.dir, "claims").length, 0);
});

test("a cross-site request cannot claim", async () => {
  const r = await rig();
  const evil = await claimHandler(post("/api/packs/claim", { code: r.code }, { origin: "https://evil.example" }), r.o);
  assert.equal(evil.status, 403);
  const site = await claimHandler(post("/api/packs/claim", { code: r.code }, { "sec-fetch-site": "cross-site" }), r.o);
  assert.equal(site.status, 403);
  assert.equal(files(r.dir, "claims").length, 0);
});

test("rate limit: too many claim attempts get 429 with Retry-After, per client", async () => {
  const r = await rig({}, 3);
  for (let i = 0; i < 3; i++) assert.equal((await r.claim({ code: "bad" }, { "x-forwarded-for": "9.9.9.9" })).status, 400);
  const limited = await r.claim({ code: r.code }, { "x-forwarded-for": "9.9.9.9" });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) >= 1);
  assert.equal(files(r.dir, "claims").length, 0, "a limited request does nothing");
  const other = await r.claim({ code: r.code }, { "x-forwarded-for": "8.8.8.8" });
  assert.equal(other.status, 200, "another client is not affected");
});

test("failures are fixed messages: no code, token or internal detail, and nothing is logged with them", async () => {
  const r = await rig();
  const logged: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  try {
    const ok = await r.claim({ code: r.code });
    const token = (ok.headers.get("set-cookie") ?? "").split(";")[0].split("=")[1];
    r.lots.state.fail = true;
    const res = await r.status({ code: r.code }, { cookie: `teatrail_device=${token}` });
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.ok(!text.includes("chain unreachable"));
    assert.ok(!text.includes(r.code) && !text.includes(token));
    assert.ok(!logged.join("\n").includes(r.code) && !logged.join("\n").includes(token));
  } finally {
    Object.assign(console, orig);
  }
});

test("simultaneous claims over HTTP: one browser wins, the rest are told 'registered elsewhere'", async () => {
  const r = await rig();
  const rs = await Promise.all(Array.from({ length: 15 }, () => r.claim({ code: r.code })));
  const states = await Promise.all(rs.map(async (x) => (await x.json()).state));
  assert.equal(states.filter((s) => s === "claimed_now").length, 1);
  assert.equal(states.filter((s) => s === "registered_elsewhere").length, 14);
  assert.equal(rs.filter((x) => x.headers.get("set-cookie")).length, 1);
});

test("cookie Secure flag: on by default, off only for plain-http localhost or the non-production rehearsal switch", async () => {
  const { cookieSecure } = await import("../../src/lib/packs/http");
  const req = (url: string, h: Record<string, string> = {}) => new Request(url, { headers: h });
  assert.equal(cookieSecure(req("https://tea.example/x", { host: "tea.example" }), {}), true);
  assert.equal(cookieSecure(req("http://192.168.1.5:3000/x", { host: "192.168.1.5:3000" }), {}), true, "a phone on http is NOT silently allowed");
  assert.equal(cookieSecure(req("http://localhost:3000/x", { host: "localhost:3000" }), {}), false);
  assert.equal(cookieSecure(req("http://192.168.1.5:3000/x", { host: "192.168.1.5:3000" }), { TEATRAIL_INSECURE_COOKIE: "1" }), false);
  assert.equal(cookieSecure(req("http://192.168.1.5:3000/x", { host: "192.168.1.5:3000" }), { TEATRAIL_INSECURE_COOKIE: "1", NODE_ENV: "production" }), true, "production ignores the switch");
});
