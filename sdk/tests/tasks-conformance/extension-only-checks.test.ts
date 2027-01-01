import { describe, expect, it, vi } from "vitest";

// The real list is empty until the first Tasks check lands behind the flag,
// so this file gives it test-only ids. Nothing outside this file sees them.
vi.mock("../../src/conformance-new-check-ids.js", () => ({
  NEW_MCP_CHECK_IDS: [],
  NEW_MCP_TASKS_CHECK_IDS: [
    "test-new-extension-check",
    "test-new-both-wires-check",
  ],
  NEW_MCP_TASKS_TOOL_CHECK_IDS: [],
  NEW_MCP_APPS_CHECK_IDS: [],
  NEW_OAUTH_CHECK_IDS: [],
}));
vi.mock("../../src/conformance-sources.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/conformance-sources.js")>();
  return {
    ...actual,
    TASKS_CHECK_SOURCES: {
      ...actual.TASKS_CHECK_SOURCES,
      "test-new-extension-check": { modern: "https://example.test/extension" },
      "test-new-both-wires-check": {
        legacy: "https://example.test/legacy",
        modern: "https://example.test/extension",
      },
    },
  };
});

import { MCPAuthError } from "../../src/mcp-client-manager/errors.js";
import type { MCPServerConfig } from "../../src/mcp-client-manager/index.js";
import { TASKS_CHECK_SOURCES } from "../../src/conformance-sources.js";
import { notApplicableOnPinnedVersion } from "../../src/tasks-conformance/extension-only-checks.js";
import {
  MCP_TASKS_CHECK_IDS,
  type MCPTasksCheckId,
} from "../../src/tasks-conformance/types.js";

const EXTENSION_ONLY = "test-new-extension-check" as MCPTasksCheckId;
const BOTH_WIRES = "test-new-both-wires-check" as MCPTasksCheckId;
const LOGIN_WALL = new MCPAuthError("Unauthorized", 401);

function pinnedTo(mcpProtocolVersion?: string): MCPServerConfig {
  return {
    url: "https://example.test/mcp",
    ...(mcpProtocolVersion ? { mcpProtocolVersion } : {}),
  } as MCPServerConfig;
}

describe("notApplicableOnPinnedVersion", () => {
  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "skips an extension-only new check behind a login wall on %s",
    (version) => {
      expect(
        notApplicableOnPinnedVersion(
          EXTENSION_ONLY,
          pinnedTo(version),
          LOGIN_WALL
        )
      ).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: { message: "check applies to the extension wire only" },
      });
    }
  );

  it("also skips when the refusal carries no status (an expired token)", () => {
    expect(
      notApplicableOnPinnedVersion(
        EXTENSION_ONLY,
        pinnedTo("2025-11-25"),
        new MCPAuthError("Token expired")
      )?.skipReason
    ).toBe("not-applicable");
  });

  it("leaves the check alone on the version that has the extension", () => {
    expect(
      notApplicableOnPinnedVersion(
        EXTENSION_ONLY,
        pinnedTo("2026-07-28"),
        LOGIN_WALL
      )
    ).toBeUndefined();
  });

  it("leaves the check alone when the run has no pinned version", () => {
    expect(
      notApplicableOnPinnedVersion(EXTENSION_ONLY, pinnedTo(), LOGIN_WALL)
    ).toBeUndefined();
    expect(
      notApplicableOnPinnedVersion(
        EXTENSION_ONLY,
        { command: "node", args: ["server.js"] },
        LOGIN_WALL
      )
    ).toBeUndefined();
  });

  it.each([
    ["a refused connection", new TypeError("fetch failed")],
    [
      "a refused connection with its cause",
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), {
        code: "ECONNREFUSED",
      }),
    ],
    ["a 403", new MCPAuthError("Forbidden", 403)],
    ["a timeout", new Error("Request timed out")],
  ])("does not turn %s into a skip", (_name, error) => {
    expect(
      notApplicableOnPinnedVersion(
        EXTENSION_ONLY,
        pinnedTo("2025-11-25"),
        error
      )
    ).toBeUndefined();
  });

  it("leaves a new check that also runs on the legacy wire alone", () => {
    expect(
      notApplicableOnPinnedVersion(
        BOTH_WIRES,
        pinnedTo("2025-11-25"),
        LOGIN_WALL
      )
    ).toBeUndefined();
  });

  it("leaves every check in the main list alone, extension-only or not", () => {
    const extensionOnly = MCP_TASKS_CHECK_IDS.filter(
      (id) => !("legacy" in TASKS_CHECK_SOURCES[id])
    );
    expect(extensionOnly.length).toBeGreaterThan(0);
    for (const id of MCP_TASKS_CHECK_IDS) {
      expect(
        notApplicableOnPinnedVersion(id, pinnedTo("2025-11-25"), LOGIN_WALL),
        id
      ).toBeUndefined();
    }
  });
});
