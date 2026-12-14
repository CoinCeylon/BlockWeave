// The two HTTP handlers, written against plain Request/Response so they can be tested without a server.
// Both are POST only: opening the claim link (a GET page load) can never change anything.
import { claimPack, packStatus, type PackDeps, type PackResult } from "./service";
import { PackStoreError } from "./store";
import { LotSourceError } from "./lotSource";
import { NO_STORE, clientKey, cookieSecure, deviceCookie, deviceTokenFrom, readSmallJson, sameOrigin } from "./http";
import type { RateLimiter } from "./rateLimit";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

function failure(e: unknown): Response {
  // Fixed wording, no details: the underlying error might mention paths, and must never contain a code or token.
  if (e instanceof LotSourceError) return json({ error: "unavailable", message: "The lot's journey cannot be confirmed right now, so nothing was registered. Please try again in a moment." }, 503);
  if (e instanceof PackStoreError) return json({ error: "unavailable", message: "Registration is not available right now. Nothing was registered." }, 503);
  console.error("[teatrail] pack request failed"); // no error text: it could carry request data
  return json({ error: "unavailable", message: "Something went wrong on our side. Nothing was registered." }, 503);
}

function reply(r: PackResult, secure: boolean): Response {
  if (!r.ok) {
    if (r.error === "invalid_code") return json({ error: "invalid_code", message: "That code is not in the right format." }, 400);
    return json({ error: "unknown_pack", message: "We do not recognise this pack code." }, 404);
  }
  return json(r.view, 200, r.issuedToken ? { "Set-Cookie": deviceCookie(r.issuedToken, secure) } : {});
}

type Opts = { deps: PackDeps; limiter: RateLimiter };

async function handle(req: Request, { limiter }: Opts, run: (code: unknown, token: string | null) => Promise<PackResult>): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "forbidden", message: "This request did not come from the TeaTrail page." }, 403);
  const key = clientKey(req);
  if (!limiter.allow(key)) return json({ error: "rate_limited", message: "Too many attempts. Please wait a minute and try again." }, 429, { "Retry-After": String(limiter.retryAfter(key)) });
  const body = await readSmallJson(req);
  if (!body || typeof body.code !== "string") return json({ error: "invalid_code", message: "That code is not in the right format." }, 400);
  try {
    return reply(await run(body.code, deviceTokenFrom(req)), cookieSecure(req));
  } catch (e) {
    return failure(e);
  }
}

/** Looks only. Never writes. */
export const statusHandler = (req: Request, o: Opts) => handle(req, o, (code, token) => packStatus(o.deps, code, token));

/** The only handler that can register a pack. */
export const claimHandler = (req: Request, o: Opts) => handle(req, o, (code, token) => claimPack(o.deps, code, token));
