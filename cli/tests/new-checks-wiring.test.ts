import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CONFORMANCE_NEW_CHECKS_FLAG } from "@mcpjam/sdk";
import { buildProtocolRunConfig } from "../src/commands/conformance.js";
import { buildTasksConformanceConfig } from "../src/commands/tasks.js";
import { buildAppsConformanceConfig } from "../src/lib/apps-conformance-config.js";
import { loadAppsSuiteConfig } from "../src/lib/config-file.js";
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

test("the Apps tool-call check and its --fixture-tool option exist only with new checks on", () => {
  const id = "ui-tool-result-content-present";
  setNewChecksFlagForTesting(false);
  try {
    assert.throws(
      () => buildAppsConformanceConfig({ ...TARGET, checkId: [id] }),
      new RegExp(`Unknown check id: ${id}`),
    );
    assert.throws(
      () => buildAppsConformanceConfig({ ...TARGET, fixtureTool: ["hello-app"] }),
      /Unknown option: --fixture-tool/,
    );
    assert.deepEqual(
      buildAppsConformanceConfig({ ...TARGET, category: ["tools"] }).checkIds,
      ["ui-tool-metadata-valid"],
    );
  } finally {
    setNewChecksFlagForTesting(undefined);
  }

  setNewChecksFlagForTesting(true);
  try {
    const config = buildAppsConformanceConfig({
      ...TARGET,
      checkId: [id],
      fixtureTool: ["hello-app", " ", "show-chart"],
    });
    assert.deepEqual(config.checkIds, [id]);
    assert.deepEqual(config.fixtures, {
      toolCalls: [{ toolName: "hello-app" }, { toolName: "show-chart" }],
    });
    assert.deepEqual(
      buildAppsConformanceConfig({ ...TARGET, category: ["tools"] }).checkIds,
      ["ui-tool-metadata-valid", id],
    );
    assert.equal(
      buildAppsConformanceConfig({ ...TARGET }).fixtures,
      undefined,
    );
  } finally {
    setNewChecksFlagForTesting(undefined);
  }
});

test("an Apps suite config file takes fixtures.toolCalls only with new checks on", () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-apps-fixtures-"));
  const write = (run: unknown): string => {
    const path = join(dir, "config.json");
    writeFileSync(
      path,
      JSON.stringify({ target: { url: TARGET.url }, runs: [run] }),
      "utf-8",
    );
    return path;
  };
  const fixtures = {
    toolCalls: [{ toolName: "show-chart", arguments: { range: "week" } }],
  };
  try {
    setNewChecksFlagForTesting(false);
    assert.throws(
      () => loadAppsSuiteConfig(write({ fixtures })),
      /runs\[0\]\.fixtures is not a setting of an Apps run/,
    );

    setNewChecksFlagForTesting(true);
    assert.deepEqual(
      loadAppsSuiteConfig(write({ fixtures })).runs[0]?.fixtures,
      fixtures,
    );
    assert.throws(
      () => loadAppsSuiteConfig(write({ fixtures: { toolCall: [] } })),
      /runs\[0\]\.fixtures has unknown key "toolCall"; expected toolCalls/,
    );
    assert.throws(
      () =>
        loadAppsSuiteConfig(
          write({ fixtures: { promptGets: [{ promptName: "welcome" }] } }),
        ),
      /unknown key "promptGets"/,
    );
    assert.throws(
      () => loadAppsSuiteConfig(write({ fixtures: { toolCalls: [{}] } })),
      /runs\[0\]\.fixtures\.toolCalls\[0\]\.toolName must be a non-empty string/,
    );
  } finally {
    setNewChecksFlagForTesting(undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});
