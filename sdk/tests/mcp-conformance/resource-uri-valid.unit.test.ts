import { describe, expect, it } from "vitest";
import { MCPAuthError } from "../../src/mcp-client-manager/errors.js";
import type { MCPClientCheckContext } from "../../src/mcp-conformance/types.js";
import {
  checkRunsOnVersion,
  MCP_CHECK_IDS,
} from "../../src/mcp-conformance/types.js";
import { RESOURCE_CHECKS } from "../../src/mcp-conformance/checks/resources.js";

const CHECK_ID = "resource-uri-valid";

function getCheck() {
  const check = RESOURCE_CHECKS.find(({ id }) => String(id) === CHECK_ID);
  if (!check) throw new Error(`Missing ${CHECK_ID} definition`);
  return check;
}

function makeContext({
  uris = [],
  capabilities = { resources: {} },
  listingError,
  unlisted,
}: {
  uris?: string[];
  capabilities?: Record<string, unknown>;
  listingError?: unknown;
  unlisted?: boolean;
} = {}) {
  return {
    manager: {},
    client: {},
    serverId: "server-1",
    config: {
      era: "legacy",
      checkTimeout: 1000,
      fixtures: { toolCalls: [], promptGets: [] },
    },
    initializationInfo: { serverCapabilities: capabilities },
    listingErrors: listingError
      ? new Map([["resources", listingError]])
      : undefined,
    unlisted: unlisted ? ["resources"] : [],
    availableTools: [],
    availablePrompts: [],
    availableResources: uris,
    availableResourceTemplates: [],
  } as unknown as MCPClientCheckContext;
}

describe("resource-uri-valid", () => {
  it("is listed, title-cased, and runs on all rubric revisions", () => {
    const check = getCheck();

    expect(MCP_CHECK_IDS.map(String)).toContain(CHECK_ID);
    expect(check.title).toBe("Resource URI Valid");
    for (const version of [
      "2025-03-26",
      "2025-06-18",
      "2025-11-25",
      "2026-07-28",
    ] as const) {
      expect(checkRunsOnVersion(check.id, version)).toBe(true);
    }
  });

  it("passes when every listed URI is valid", async () => {
    const result = await getCheck().run(
      makeContext({
        uris: [
          "hello://greeting",
          "https://example.com/a",
          "file:///tmp/a.txt",
        ],
      })
    );

    expect(result).toMatchObject({
      status: "passed",
      details: { resourceCount: 3 },
    });
  });

  it.each(["not a uri", "/greeting", "1hello_x://greeting", "hello://ñandú"])(
    "fails a listed URI that isn't a valid RFC 3986 URI: %s",
    async (uri) => {
      const result = await getCheck().run(
        makeContext({ uris: ["hello://greeting", uri] })
      );

      expect(result).toMatchObject({
        status: "failed",
        details: { invalidUris: [{ index: 1, uri }] },
      });
    }
  );

  it("doesn't apply when the server lists no resources", async () => {
    const result = await getCheck().run(makeContext());

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("doesn't apply when the server declares no resources", async () => {
    const result = await getCheck().run(makeContext({ capabilities: {} }));

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("asks for a login when resources/list is refused", async () => {
    const result = await getCheck().run(
      makeContext({
        listingError: new MCPAuthError("Authorization required", 401),
        unlisted: true,
      })
    );

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { authorizationRequired: true, missingInput: "login" },
    });
  });

  it("can't run, without a setup gap, when resources/list failed", async () => {
    const result = await getCheck().run(
      makeContext({
        listingError: new Error("Invalid result for resources/list"),
        unlisted: true,
      })
    );

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { listingError: "Invalid result for resources/list" },
    });
    expect(result.details).not.toHaveProperty("missingInput");
  });
});
