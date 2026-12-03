// RFC 8785 JSON Canonicalization Scheme (JCS) for the v2 checkpoint envelope, and the SHA-256 digest.
//
// Pure, no dependencies, and the SAME source runs in the browser and in Node: strings and numbers are
// serialised with the ECMAScript JSON.stringify rules that RFC 8785 itself specifies, object keys are sorted by
// UTF-16 code units, and the hash uses WebCrypto (global in modern Node and in browsers), so there is one
// implementation to keep identical instead of two. Do NOT replace canonicalize with JSON.stringify: key order and
// escaping are exactly what makes two parties compute the same digest.
//
// Only JSON values are accepted. bigint, undefined, NaN, Infinity, functions, symbols, Dates and Maps throw, as
// do strings with lone surrogates (not I-JSON). The envelope carries quantities as decimal STRINGS, so no number
// above 2^53 ever needs to be serialised.

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (n >= 0xdc00 && n <= 0xdfff) i++;
      else return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

/** The RFC 8785 canonical form of a JSON value, as a string (UTF-8 encode it before hashing). */
export function canonicalize(value: unknown, path = "$"): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean": return value ? "true" : "false";
    case "string":
      if (hasLoneSurrogate(value)) throw new Error(`${path}: string contains a lone surrogate (not valid I-JSON)`);
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new Error(`${path}: ${value} cannot be represented in JSON`);
      return JSON.stringify(value); // ECMAScript Number-to-String, as RFC 8785 section 3.2.2.3 requires; -0 becomes "0"
    case "object": {
      if (Array.isArray(value)) {
        return "[" + value.map((v, i) => {
          if (v === undefined) throw new Error(`${path}[${i}]: undefined is not a JSON value`);
          return canonicalize(v, `${path}[${i}]`);
        }).join(",") + "]";
      }
      if (!isPlainObject(value)) throw new Error(`${path}: only plain objects and arrays are JSON values`);
      const keys = Object.keys(value).sort(); // default sort compares UTF-16 code units, which is what the RFC requires
      return "{" + keys.map((k) => {
        const v = value[k];
        if (v === undefined) throw new Error(`${path}.${k}: undefined is not a JSON value (omit the key)`);
        if (hasLoneSurrogate(k)) throw new Error(`${path}: a key contains a lone surrogate`);
        return JSON.stringify(k) + ":" + canonicalize(v, `${path}.${k}`);
      }).join(",") + "}";
    }
    default:
      throw new Error(`${path}: a ${typeof value} is not a JSON value`);
  }
}

export const utf8Bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

const toHex = (b: ArrayBuffer): string => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

/** SHA-256 as 64 lowercase hex characters. */
export async function sha256Hex(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto (crypto.subtle) is not available in this environment");
  return toHex(await subtle.digest("SHA-256", data as unknown as BufferSource));
}

/** Domain separation: the digest of a checkpoint can never collide with a hash of anything else TeaTrail signs. */
export const CHECKPOINT_DOMAIN = "TeaTrail/checkpoint/v2\n";

/** SHA-256( UTF8("TeaTrail/checkpoint/v2\n") || UTF8(canonical JSON) ), the value stored in the datum. */
export async function digestOfCanonical(canonicalJson: string): Promise<string> {
  return sha256Hex(utf8Bytes(CHECKPOINT_DOMAIN + canonicalJson));
}
