import assert from "node:assert/strict";
import test from "node:test";
import { CONFORMANCE_NEW_CHECKS_FLAG } from "@mcpjam/sdk";
import { buildProtocolRunConfig } from "../src/commands/conformance.js";
import { buildTasksConformanceConfig } from "../src/commands/tasks.js";
import { buildAppsConformanceConfig } from "../src/lib/apps-conformance-config.js";
import {
  NEW_CHECKS_FLAG_KEY,
  setNewChecksFlagForTesting,
} from "../src/lib/new-checks-flag.js";

const TARGET = { url: "https://example.com/mcp" };

test("the CLI asks for the flag the SDK names", () => {
  assert.equal(NEW_CHECKS_FLAG_KEY, CONFORMANCE_NEW_CHECKS_FLAG);
});

test("an id no list holds is unknown whether new checks are on or off", () => {
  for (const answer of [false, true]) {
    setNewChecksFlagForTesting(answer);
    try {
      assert.throws(
        () => buildProtocolRunConfig({ checkId: ["no-such-check"] }),
        /Unknown check id: no-such-check/,
      );
      assert.throws(
        () => buildTasksConformanceConfig({ ...TARGET, checkId: ["no-such-check"] }),
        /Unknown check id: no-such-check/,
      );
      assert.throws(
        () => buildAppsConformanceConfig({ ...TARGET, checkId: ["no-such-check"] }),
        /Unknown check id: no-such-check/,
      );
    } finally {
      setNewChecksFlagForTesting(undefined);
    }
  }
});
