import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLIENT_PAGE_BUNDLE_BUDGET_BYTES,
  PAGE_BUNDLE_BUDGET_BYTES,
  clientPageBundleOverBudget,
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

test("the client page's run page has its own budget, named in its failure", () => {
  assert.equal(
    clientPageBundleOverBudget(CLIENT_PAGE_BUNDLE_BUDGET_BYTES),
    null,
  );
  assert.ok(CLIENT_PAGE_BUNDLE_BUDGET_BYTES > PAGE_BUNDLE_BUDGET_BYTES);
  const message = clientPageBundleOverBudget(
    CLIENT_PAGE_BUNDLE_BUDGET_BYTES + 1,
  );
  assert.match(message, /over its 9408\.0 KiB budget/);
  assert.match(message, /CLIENT_PAGE_BUNDLE_BUDGET_BYTES/);
});
