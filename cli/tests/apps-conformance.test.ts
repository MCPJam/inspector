import assert from "node:assert/strict";
import test from "node:test";
import { buildAppsConformanceConfig } from "../src/lib/apps-conformance-config.js";
import { CliError } from "../src/lib/output.js";

test("buildAppsConformanceConfig rejects unknown categories and check ids", () => {
  assert.throws(
    () =>
      buildAppsConformanceConfig({
        url: "https://example.com/mcp",
        category: ["tools", "bogus"],
      }),
    (error) =>
      error instanceof CliError &&
      error.message.includes("Unknown category"),
  );

  assert.throws(
    () =>
      buildAppsConformanceConfig({
        url: "https://example.com/mcp",
        checkId: ["ui-tool-metadata-valid", "bogus"],
      }),
    (error) =>
      error instanceof CliError &&
      error.message.includes("Unknown check id"),
  );
});

test("buildAppsConformanceConfig expands categories into check ids", () => {
  const config = buildAppsConformanceConfig({
    url: "https://example.com/mcp",
    category: ["tools"],
  });

  assert.deepEqual(config.checkIds, [
    "ui-tool-metadata-valid",
    "ui-tool-result-content-present",
  ]);
});

test("buildAppsConformanceConfig turns --fixture-tool into tool-call fixtures", () => {
  const config = buildAppsConformanceConfig({
    url: "https://example.com/mcp",
    checkId: ["ui-tool-result-content-present"],
    fixtureTool: ["hello-app", " ", "show-chart"],
  });

  assert.deepEqual(config.checkIds, ["ui-tool-result-content-present"]);
  // A blank name is dropped, not sent as a tool to call.
  assert.deepEqual(config.fixtures, {
    toolCalls: [{ toolName: "hello-app" }, { toolName: "show-chart" }],
  });
  // Without the option no tool is ever called.
  assert.equal(
    buildAppsConformanceConfig({ url: "https://example.com/mcp" }).fixtures,
    undefined,
  );
});

test("buildAppsConformanceConfig lets explicit check ids override categories", () => {
  const config = buildAppsConformanceConfig({
    url: "https://example.com/mcp",
    category: ["resources"],
    checkId: ["ui-tool-metadata-valid"],
  });

  assert.deepEqual(config.checkIds, ["ui-tool-metadata-valid"]);
});

test("buildAppsConformanceConfig pins mcpProtocolVersion when --protocol-version is a known version", () => {
  const config = buildAppsConformanceConfig({
    url: "https://example.com/mcp",
    protocolVersion: "2026-07-28",
  });

  assert.equal(
    (config as { mcpProtocolVersion?: string }).mcpProtocolVersion,
    "2026-07-28",
  );
});

test("buildAppsConformanceConfig rejects an unknown --protocol-version", () => {
  assert.throws(
    () =>
      buildAppsConformanceConfig({
        url: "https://example.com/mcp",
        protocolVersion: "not-a-real-version",
      }),
    (error) =>
      error instanceof CliError &&
      error.message.includes("Unknown --protocol-version"),
  );
});

test("buildAppsConformanceConfig rejects --protocol-version against a stdio target", () => {
  assert.throws(
    () =>
      buildAppsConformanceConfig({
        command: "node",
        args: ["server.js"],
        protocolVersion: "2026-07-28",
      }),
    (error) =>
      error instanceof CliError &&
      error.message.includes("HTTP target"),
  );
});
