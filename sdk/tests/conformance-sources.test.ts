import { describe, expect, it } from "vitest";
import {
  APPS_CHECK_SOURCES,
  CONFORMANCE_CHECK_SOURCES,
  OAUTH_CHECK_SOURCES,
  PROTOCOL_CHECK_SOURCES,
  TASKS_CHECK_SOURCES,
  conformanceCheckSourceUrl,
} from "../src/conformance-sources.js";
import { CHECK_ERAS } from "../src/mcp-conformance/types.js";
import { CONFORMANCE_CHECK_METADATA } from "../src/oauth-conformance/types.js";

import {
  visibleMcpAppsCheckIds,
  visibleMcpCheckIds,
  visibleMcpTasksCheckIds,
} from "../src/conformance-new-checks.js";

// The records cover the checks behind the `conformance-new-checks` flag too.
const MCP_CHECK_IDS = visibleMcpCheckIds(true);
const MCP_APPS_CHECK_IDS = visibleMcpAppsCheckIds(true);
const MCP_TASKS_CHECK_IDS = visibleMcpTasksCheckIds(true);

const SUITES = {
  protocol: PROTOCOL_CHECK_SOURCES,
  apps: APPS_CHECK_SOURCES,
  tasks: TASKS_CHECK_SOURCES,
  oauth: OAUTH_CHECK_SOURCES,
} as const;

const ALLOWED_HOSTS = new Set([
  "modelcontextprotocol.io",
  "github.com",
  "www.rfc-editor.org",
  "datatracker.ietf.org",
]);

describe("conformance check sources", () => {
  it("covers every check id of every suite, and nothing else", () => {
    expect(Object.keys(PROTOCOL_CHECK_SOURCES).sort()).toEqual(
      [...MCP_CHECK_IDS].sort()
    );
    expect(Object.keys(APPS_CHECK_SOURCES).sort()).toEqual(
      [...MCP_APPS_CHECK_IDS].sort()
    );
    expect(Object.keys(TASKS_CHECK_SOURCES).sort()).toEqual(
      [...MCP_TASKS_CHECK_IDS].sort()
    );
    expect(Object.keys(OAUTH_CHECK_SOURCES).sort()).toEqual(
      Object.keys(CONFORMANCE_CHECK_METADATA).sort()
    );
  });

  it("keeps check ids unique across suites so one table can resolve them", () => {
    const total = Object.values(SUITES).reduce(
      (sum, suite) => sum + Object.keys(suite).length,
      0
    );
    expect(Object.keys(CONFORMANCE_CHECK_SOURCES)).toHaveLength(total);
  });

  it("links only to https pages on the spec's own hosts", () => {
    for (const source of Object.values(CONFORMANCE_CHECK_SOURCES)) {
      if (!source) continue;
      for (const url of [
        source.legacy,
        source.modern,
        ...Object.values(source.byVersion ?? {}),
      ]) {
        if (url === undefined) continue;
        const parsed = new URL(url);
        expect(parsed.protocol).toBe("https:");
        expect(ALLOWED_HOSTS.has(parsed.host)).toBe(true);
      }
    }
  });

  it("names a section for every era a protocol check runs in", () => {
    for (const id of MCP_CHECK_IDS) {
      const source = PROTOCOL_CHECK_SOURCES[id];
      for (const era of CHECK_ERAS[id]) {
        expect(source[era as keyof typeof source], `${id} (${era})`).toMatch(
          era === "legacy" ? /\/2025-11-25\// : /\/2026-07-28\//
        );
      }
    }
  });
});

describe("conformanceCheckSourceUrl", () => {
  it.each(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"])(
    "links the OAuth code and state checks to RFC 6749 for MCP %s",
    (version) => {
      for (const checkId of [
        "oauth_authorization_response_single_code",
        "oauth_authorization_response_single_state",
      ]) {
        expect(conformanceCheckSourceUrl(checkId, version)).toBe(
          "https://www.rfc-editor.org/rfc/rfc6749#section-3.1"
        );
      }
    }
  );

  it.each([
    ["2025-03-26", 12],
    ["2025-06-18", 13],
    ["2025-11-25", 13],
    ["2026-07-28", 13],
  ])(
    "links the token cache check to the draft cited by MCP %s",
    (version, draft) => {
      expect(
        conformanceCheckSourceUrl("oauth_token_response_no_store", version)
      ).toBe(
        `https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-${draft}#section-3.2.3`
      );
    }
  );

  it.each([
    "prompt-embedded-resource-uri-valid",
    "prompt-embedded-resource-text-or-blob",
  ])("links %s to embedded resources on every rubric revision", (checkId) => {
    const versions = ["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];

    for (const version of versions) {
      expect(conformanceCheckSourceUrl(checkId, version)).toContain(
        "/server/prompts#embedded-resources"
      );
    }
  });

  it.each(["prompt-image-data-base64", "prompt-image-mime-type-valid"])(
    "links %s to image content on every rubric revision",
    (checkId) => {
      for (const version of [
        "2025-03-26",
        "2025-06-18",
        "2025-11-25",
        "2026-07-28",
      ]) {
        expect(conformanceCheckSourceUrl(checkId, version)).toContain(
          "/server/prompts#image-content"
        );
      }
    }
  );

  it.each(["prompt-audio-data-base64", "prompt-audio-mime-type-valid"])(
    "links %s to audio content on every rubric revision",
    (checkId) => {
      for (const version of [
        "2025-03-26",
        "2025-06-18",
        "2025-11-25",
        "2026-07-28",
      ]) {
        expect(conformanceCheckSourceUrl(checkId, version)).toContain(
          "/server/prompts#audio-content"
        );
      }
    }
  );

  it("links resource-uri-valid to resource security on every rubric revision", () => {
    for (const version of [
      "2025-03-26",
      "2025-06-18",
      "2025-11-25",
      "2026-07-28",
    ]) {
      expect(
        conformanceCheckSourceUrl("resource-uri-valid", version)
      ).toContain("/server/resources#security-considerations");
    }
  });

  it("picks the section of the negotiated revision", () => {
    expect(conformanceCheckSourceUrl("tools-list", "2025-06-18")).toBe(
      "https://modelcontextprotocol.io/specification/2025-11-25/server/tools#listing-tools"
    );
    expect(conformanceCheckSourceUrl("tools-list", "2026-07-28")).toBe(
      "https://modelcontextprotocol.io/specification/2026-07-28/server/tools#listing-tools"
    );
  });

  it("links Functional SSE Streams to the multiple-connections rule", () => {
    expect(
      conformanceCheckSourceUrl("server-sse-streams-functional", "2025-11-25")
    ).toBe(
      "https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#multiple-connections"
    );
  });

  it("links the completions capability check to both era specs", () => {
    expect(
      conformanceCheckSourceUrl("completions-capability-declared", "2025-11-25")
    ).toBe(
      "https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/completion"
    );
    expect(
      conformanceCheckSourceUrl("completions-capability-declared", "2026-07-28")
    ).toBe(
      "https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/completion"
    );
  });

  it("prefers the current revision when the version is unknown", () => {
    const modern =
      "https://modelcontextprotocol.io/specification/2026-07-28/server/tools#listing-tools";
    expect(conformanceCheckSourceUrl("tools-list")).toBe(modern);
    expect(conformanceCheckSourceUrl("tools-list", null)).toBe(modern);
    expect(conformanceCheckSourceUrl("tools-list", "1999-01-01")).toBe(modern);
  });

  it("links a single-era check to its era whatever the version says", () => {
    expect(conformanceCheckSourceUrl("ping", "2026-07-28")).toBe(
      "https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/ping"
    );
    expect(
      conformanceCheckSourceUrl("modern-server-discover", "2025-11-25")
    ).toBe(
      "https://modelcontextprotocol.io/specification/2026-07-28/server/discover"
    );
  });

  it("resolves the extension suites from their own specs", () => {
    expect(
      conformanceCheckSourceUrl("ui-tool-metadata-valid", "2025-11-25")
    ).toMatch(/^https:\/\/github\.com\/modelcontextprotocol\/ext-apps\//);
    expect(
      conformanceCheckSourceUrl("tasks-mcp-name-routing", "2026-07-28")
    ).toMatch(/^https:\/\/github\.com\/modelcontextprotocol\/ext-tasks\//);
    expect(conformanceCheckSourceUrl("tasks-ttl-shape", "2025-11-25")).toBe(
      "https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks#ttl-and-resource-management"
    );
  });

  it("has no link for heuristics, flow steps, or unknown ids", () => {
    expect(conformanceCheckSourceUrl("verify_profile_shape")).toBeUndefined();
    expect(conformanceCheckSourceUrl("authorization_request")).toBeUndefined();
    expect(conformanceCheckSourceUrl("toString")).toBeUndefined();
  });
});
