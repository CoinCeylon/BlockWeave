import test from "node:test";
import assert from "node:assert/strict";
import { lotCode } from "../src/lib/lotCode";

test("lotCode: 8 upper-case characters of the token, different for different lots", () => {
  const a = "f99eb2958674835010c2ae4a4618621cc04627bb9603c69a8d8e564f6a1ad43d";
  const b = "3dae168260333e838cfd19a8442a84a6b469f9fe153ce5a8498de3eac96003ea";
  assert.equal(lotCode(a), "F99EB295");
  assert.equal(lotCode(b), "3DAE1682");
  assert.notEqual(lotCode(a), lotCode(b));
  assert.equal(lotCode("abc"), "ABC");
});
