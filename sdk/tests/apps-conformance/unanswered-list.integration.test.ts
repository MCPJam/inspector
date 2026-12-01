/**
 * A `resources/list` the server refuses, graded through a real run. A
 * method-not-found answer reaches the grader as an empty list (the client
 * manager turns it into one): Apps 2026-01-26 `apps.mdx:393` lets servers omit
 * UI-only resources from `resources/list`, so there is nothing to grade. An
 * internal error is no answer about the listing, so the check could not run.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  MCPAppsConformanceTest,
  type MCPAppsCheckId,
  type MCPAppsConformanceResult,
} from "../../src/apps-conformance/index.js";
import {
  type RawMethodErrors,
  rawUiTool,
  serveRawAppsFixture,
} from "../support/raw-apps-fixture.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

async function runApps(
  errors: RawMethodErrors
): Promise<MCPAppsConformanceResult> {
  const fixture = await serveRawAppsFixture({ tools: [rawUiTool()] }, errors);
  closers.push(() => fixture.close());
  return new MCPAppsConformanceTest({
    url: fixture.url,
    protocolVersion: "2025-11-25",
    timeout: 8_000,
    __suppressTelemetry: true,
  } as never).run();
}

const check = (result: MCPAppsConformanceResult, id: MCPAppsCheckId) =>
  result.checks.find((entry) => entry.id === id);

describe("ui-listed-resources-valid when resources/list is refused", () => {
  it.each(["Method not found", "No such method", "Unsupported result type"])(
    "is not applicable when the server answers -32601 (%s)",
    async (message) => {
      // -32601 is the method-not-found code whatever the message says.
      const result = await runApps({
        "resources/list": { code: -32601, message },
      });
      const listed = check(result, "ui-listed-resources-valid");
      expect([listed?.status, listed?.skipReason]).toEqual([
        "skipped",
        "not-applicable",
      ]);
      // The UI resource the tool links to is still read and graded.
      expect(check(result, "ui-resources-readable")?.status).toBe("passed");
    }
  );

  it.each(["Internal error", "Unsupported database version"])(
    "could not run when the server answers -32603 (%s)",
    async (message) => {
      // The code decides: -32603 is an internal error even when its message
      // contains a word such as "unsupported".
      const result = await runApps({
        "resources/list": { code: -32603, message },
      });
      const listed = check(result, "ui-listed-resources-valid");
      expect([listed?.status, listed?.skipReason]).toEqual([
        "skipped",
        "could-not-run",
      ]);
    }
  );
});
