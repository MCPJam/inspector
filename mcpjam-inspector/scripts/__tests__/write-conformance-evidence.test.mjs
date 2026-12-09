import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStartRetries } from "../write-conformance-evidence.mjs";

test("a leg that never retried records zero start retries", () => {
  assert.equal(parseStartRetries(undefined), 0);
  assert.equal(parseStartRetries("0"), 0);
});

test("a leg that ran again after its harness never started records it", () => {
  assert.equal(parseStartRetries("1"), 1);
});

test("a start retry count that is not a whole number is refused", () => {
  for (const value of ["", "-1", "1.5", "01", "one", true]) {
    assert.throws(
      () => parseStartRetries(value),
      /--start-retries must be a whole number/,
      String(value),
    );
  }
});
