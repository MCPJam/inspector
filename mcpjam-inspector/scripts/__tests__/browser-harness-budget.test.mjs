import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PAGE_BUNDLE_BUDGET_BYTES,
  pageBundleOverBudget,
} from "../browser-harness-budget.mjs";

test("a page within its budget passes", () => {
  assert.equal(pageBundleOverBudget(PAGE_BUNDLE_BUDGET_BYTES), null);
  assert.equal(pageBundleOverBudget(1024, 2048), null);
});

test("a page past its budget fails the build with both sizes", () => {
  const message = pageBundleOverBudget(3 * 1024, 2 * 1024);
  assert.match(message, /3\.0 KiB, over its 2\.0 KiB budget/);
  assert.match(message, /PAGE_BUNDLE_BUDGET_BYTES/);
});
