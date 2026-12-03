// RFC 8785 canonical JSON and the SHA-256 digest. The first group uses the RFC's OWN examples, so a mistake in
// key sorting, escaping or number formatting cannot hide behind a test written by the same hand as the code.
// Special characters are built from char codes (not typed as escapes) so no tool can silently change them.
import test from "node:test";
import assert from "node:assert/strict";
import { CHECKPOINT_DOMAIN, canonicalize, digestOfCanonical, sha256Hex, utf8Bytes } from "../../src/lib/cardano/v2/canonical";

const ch = (...codes: number[]) => String.fromCharCode(...codes);
const BS = ch(92); // a backslash
const Q = ch(34); // a double quote
const EURO = ch(0x20ac);
const EMOJI = ch(0xd83d, 0xde00); // U+1F600 as a surrogate pair
const DALET = ch(0xfb33);
const OUML = ch(0xf6);
const C1 = ch(0x80);
const CR = ch(13);

// ---- the RFC's own examples ------------------------------------------------------------------------------

test("RFC 8785 section 3.2.4: the worked example (numbers, string escapes, literals, key order)", () => {
  // the RFC input string value is: euro, $, U+000F, LF, A, ', B, ", \, \, ", /
  const value = EURO + "$" + ch(0x0f) + ch(0x0a) + "A'B" + Q + BS + BS + Q + "/";
  const numbers = JSON.parse("[333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001]");
  const input = { numbers, string: value, literals: [null, true, false] };
  // the RFC's expected output, character for character
  const stringJson = Q + EURO + "$" + BS + "u000f" + BS + "n" + "A'B" + BS + Q + BS + BS + BS + BS + BS + Q + "/" + Q;
  const expected = '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":' + stringJson + "}";
  assert.equal(canonicalize(input), expected);
});

test("RFC 8785 section 3.2.3: keys sort by UTF-16 code units, not by code point or locale", () => {
  const obj: Record<string, string> = {};
  obj[EURO] = "Euro Sign";
  obj[CR] = "Carriage Return";
  obj[DALET] = "Hebrew Letter Dalet With Dagesh";
  obj["1"] = "One";
  obj[EMOJI] = "Emoji: Grinning Face";
  obj[C1] = "Control";
  obj[OUML] = "Latin Small Letter O With Diaeresis";
  const q = (k: string, v: string) => Q + k + Q + ":" + Q + v + Q;
  const expected = "{" + [
    q(BS + "r", "Carriage Return"),
    q("1", "One"),
    q(C1, "Control"),
    q(OUML, "Latin Small Letter O With Diaeresis"),
    q(EURO, "Euro Sign"),
    q(EMOJI, "Emoji: Grinning Face"),
    q(DALET, "Hebrew Letter Dalet With Dagesh"),
  ].join(",") + "}";
  assert.equal(canonicalize(obj), expected);
  // the emoji (a surrogate pair, first unit 0xD83D) sorts BEFORE U+FB33 by code unit although it is higher by code point
  assert.ok(expected.indexOf(EMOJI) < expected.indexOf(DALET));
});

test("RFC 8785 appendix B: ECMAScript number serialisation", () => {
  const cases: [string, string][] = [
    ["0", "0"], ["-0", "0"], ["5e-324", "5e-324"], ["1.7976931348623157e308", "1.7976931348623157e+308"],
    ["1e21", "1e+21"], ["1e-7", "1e-7"], ["0.000001", "0.000001"], ["123456789012345680000", "123456789012345680000"],
    ["999999999999999900000", "999999999999999900000"], ["1e23", "1e+23"], ["9007199254740992", "9007199254740992"],
    ["4.5", "4.5"], ["0.1", "0.1"], ["100", "100"], ["1.5e300", "1.5e+300"],
  ];
  for (const [text, want] of cases) assert.equal(canonicalize(JSON.parse(text)), want, text);
});

// ---- properties the digest depends on -------------------------------------------------------------------------

test("insertion order and whitespace never matter; nesting is canonicalised at every level", () => {
  const a = { z: 1, a: { y: [3, { b: 1, a: 2 }], x: OUML }, m: null };
  const b = JSON.parse('{ "m": null, "a": {"x": "' + OUML + '", "y": [3, {"a": 2, "b": 1}]}, "z": 1 }');
  assert.equal(canonicalize(a), canonicalize(b));
  assert.equal(canonicalize(a), '{"a":{"x":"' + OUML + '","y":[3,{"a":2,"b":1}]},"m":null,"z":1}');
});

test("arrays keep their order; empty containers; control characters are escaped, DEL and non-ASCII are not", () => {
  assert.equal(canonicalize([3, 1, 2]), "[3,1,2]");
  assert.equal(canonicalize({}), "{}");
  assert.equal(canonicalize([]), "[]");
  const controls = ch(1, 0x1f, 8, 12, 10, 13, 9) + Q + BS;
  assert.equal(canonicalize(controls), Q + BS + "u0001" + BS + "u001f" + BS + "b" + BS + "f" + BS + "n" + BS + "r" + BS + "t" + BS + Q + BS + BS + Q);
  const raw = ch(0x7f) + EURO + EMOJI;
  assert.equal(canonicalize(raw), Q + raw + Q);
});

test("a string, a boolean, null and a number are each valid at the top level", () => {
  assert.equal(canonicalize("x"), '"x"');
  assert.equal(canonicalize(true), "true");
  assert.equal(canonicalize(false), "false");
  assert.equal(canonicalize(null), "null");
  assert.equal(canonicalize(42), "42");
});

test("anything that is not a JSON value is refused, with the path", () => {
  assert.throws(() => canonicalize(Number.NaN), /cannot be represented in JSON/);
  assert.throws(() => canonicalize(Infinity), /cannot be represented in JSON/);
  assert.throws(() => canonicalize(-Infinity), /cannot be represented in JSON/);
  assert.throws(() => canonicalize(undefined), /not a JSON value/);
  assert.throws(() => canonicalize(10n), /bigint is not a JSON value/);
  assert.throws(() => canonicalize(() => 1), /function is not a JSON value/);
  assert.throws(() => canonicalize(Symbol("s")), /symbol is not a JSON value/);
  assert.throws(() => canonicalize(new Date(0)), /only plain objects and arrays/);
  assert.throws(() => canonicalize(new Map()), /only plain objects and arrays/);
  assert.throws(() => canonicalize(new (class X { a = 1; })()), /only plain objects and arrays/);
  assert.throws(() => canonicalize({ a: { b: undefined } }), /\$\.a\.b: undefined/);
  assert.throws(() => canonicalize({ a: [1, undefined] }), /\$\.a\[1\]: undefined/);
  assert.throws(() => canonicalize({ a: 5n }), /\$\.a: a bigint/);
  assert.throws(() => canonicalize(ch(0xd800)), /lone surrogate/);
  assert.throws(() => canonicalize("a" + ch(0xdc00) + "b"), /lone surrogate/);
  const badKey: Record<string, number> = {};
  badKey[ch(0xd800)] = 1;
  assert.throws(() => canonicalize(badKey), /lone surrogate/);
  // a valid surrogate pair is fine
  assert.doesNotThrow(() => canonicalize(EMOJI));
});

test("an object with a null prototype canonicalises like a plain one", () => {
  const o = Object.create(null);
  o.b = 1; o.a = 2;
  assert.equal(canonicalize(o), '{"a":2,"b":1}');
});

// ---- SHA-256 and the domain-separated digest --------------------------------------------------------------------

test("sha256Hex matches the published SHA-256 vectors", async () => {
  assert.equal(await sha256Hex(utf8Bytes("")), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(await sha256Hex(utf8Bytes("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(await sha256Hex(utf8Bytes("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
});

test("the checkpoint digest is domain separated: it is not the plain hash of the canonical JSON", async () => {
  const canon = canonicalize({ a: 1 });
  assert.equal(CHECKPOINT_DOMAIN, "TeaTrail/checkpoint/v2" + ch(10));
  const plain = await sha256Hex(utf8Bytes(canon));
  const digest = await digestOfCanonical(canon);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.notEqual(digest, plain);
  assert.equal(digest, await sha256Hex(utf8Bytes("TeaTrail/checkpoint/v2" + ch(10) + canon)));
});
