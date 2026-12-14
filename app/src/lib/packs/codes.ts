// Pack codes and device tokens. Pure functions, no I/O.
//
// A pack code is 30 characters of base32 (A-Z, 2-7) = 150 random bits, printed in groups of five. It is a secret:
// whoever holds it can register the pack, so only its hash is ever stored. The code is generated from the operating
// system's random source (node:crypto) and has more than the required 128 bits.
//
// A device token is 32 random bytes (256 bits), base64url, issued by the server and kept in an HttpOnly cookie. Only
// its hash is stored. No MAC address, IP address or browser fingerprint is ever used to recognise a device.
import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const CODE_LENGTH = 30; // 30 x 5 bits = 150 bits
export const CODE_BITS = CODE_LENGTH * 5;
const CODE_PATTERN = /^[A-Z2-7]{30}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

/** A new random pack code, 150 bits, no separators (the QR carries this form). */
export function generatePackCode(random: (n: number) => Buffer = randomBytes): string {
  const bytes = random(Math.ceil(CODE_BITS / 8));
  let bits = 0;
  let acc = 0;
  let out = "";
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < CODE_LENGTH) {
      out += ALPHABET[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
    if (out.length === CODE_LENGTH) break;
  }
  return out;
}

/** The form a person can read from a sticker: XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX. */
export const formatPackCode = (code: string): string => code.match(/.{1,5}/g)?.join("-") ?? code;

/** Accepts what a person might type or what the QR carries; returns the canonical code or null. Never throws. */
export function normalizePackCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const c = input.toUpperCase().replace(/[\s-]/g, "");
  return CODE_PATTERN.test(c) ? c : null;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** What is stored in place of a code. The prefix keeps this hash from ever equalling a device hash. */
export const hashPackCode = (code: string): string => sha256(`teatrail-pack-v1:${code}`);

export const newDeviceToken = (random: (n: number) => Buffer = randomBytes): string => random(32).toString("base64url");
export const isDeviceToken = (t: unknown): t is string => typeof t === "string" && TOKEN_PATTERN.test(t);
export const hashDeviceToken = (token: string): string => sha256(`teatrail-device-v1:${token}`);
export const isHash = (h: unknown): h is string => typeof h === "string" && HASH_PATTERN.test(h);
