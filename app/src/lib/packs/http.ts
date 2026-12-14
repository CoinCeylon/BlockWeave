// HTTP-side helpers for the pack routes: input limits, same-origin check, cookie, client key, redaction.
// Raw codes and raw device tokens are never logged: the routes log only a fixed event name.
import { isDeviceToken } from "./codes";

export const COOKIE_NAME = "teatrail_device";
export const COOKIE_MAX_AGE = 60 * 60 * 24 * 400; // about 13 months, the longest browsers will keep

const MAX_BODY_BYTES = 512;

/** Reads a small JSON body. Returns null for anything that is not a small JSON object. */
export async function readSmallJson(req: Request): Promise<Record<string, unknown> | null> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) return null;
  const len = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) return null;
  let text: string;
  try { text = await req.text(); } catch { return null; }
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

/**
 * A claim must come from this site's own page. Browsers always send Origin on a cross-site POST, so a different
 * Origin (or a Sec-Fetch-Site of cross-site) is refused. A request with neither header (curl, tests) is allowed:
 * it can claim only with a valid code anyway, and cookies are not needed for that.
 */
export function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try { return !!host && new URL(origin).host === host; } catch { return false; }
}

/** The device token from the Cookie header, or null. A malformed token is treated as no token. */
export function deviceTokenFrom(req: Request): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== COOKIE_NAME) continue;
    const v = part.slice(eq + 1).trim();
    return isDeviceToken(v) ? v : null;
  }
  return null;
}

/**
 * Secure everywhere, with two exceptions that exist only so the feature can be tried without HTTPS:
 *  - plain-http localhost (browsers there either accept Secure cookies or refuse them, depending on the browser);
 *  - TEATRAIL_INSECURE_COOKIE=1 on a non-production server, for a phone-on-Wi-Fi rehearsal over http://<laptop-ip>.
 * A production build (NODE_ENV=production) ignores the second switch, so it cannot weaken a deployed server.
 */
export function cookieSecure(req: Request, env: Record<string, string | undefined> = process.env): boolean {
  if (env.TEATRAIL_INSECURE_COOKIE === "1" && env.NODE_ENV !== "production") return false;
  const proto = req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "");
  if (proto === "https") return true;
  const host = (req.headers.get("host") ?? "").split(":")[0];
  return !(host === "localhost" || host === "127.0.0.1" || host === "[::1]");
}

export function deviceCookie(token: string, secure: boolean): string {
  return `${COOKIE_NAME}=${token}; Max-Age=${COOKIE_MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/**
 * Key used only to rate-limit. Behind a proxy the first x-forwarded-for hop is the client; with none, one shared
 * bucket is used (so a direct local run is limited as a whole). It is never stored or logged.
 */
export function clientKey(req: Request): string {
  const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (xff && xff.slice(0, 64)) || "local";
}

export const NO_STORE = { "Cache-Control": "no-store" };
