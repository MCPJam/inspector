import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authFetchMock, isHostedModeMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
  isHostedModeMock: vi.fn(() => false),
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: authFetchMock,
}));

vi.mock("@/lib/apis/mode-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/apis/mode-client")>();
  return { ...actual, isHostedMode: isHostedModeMock };
});

import {
  attachToolMetadata,
  executeToolApi,
  getToolElicitationStatusApi,
  getToolExecutionResultApi,
  parseInsufficientScopeChallenge,
  respondToElicitationApi,
} from "../mcp-tools-api";
import { toolsSessionHeaders } from "../tool-execution-session";
import type { ListToolsResultWithMetadata } from "../mcp-tools-api";
import { WebApiError } from "@/lib/apis/web/base";

describe("parseInsufficientScopeChallenge (SEP-2350)", () => {
  it("narrows a well-formed challenge block", () => {
    expect(
      parseInsufficientScopeChallenge({
        requiredScope: "read write",
        resourceMetadataUrl: "https://rs.example/.well-known",
        errorDescription: "more scope",
      }),
    ).toEqual({
      requiredScope: "read write",
      resourceMetadataUrl: "https://rs.example/.well-known",
      errorDescription: "more scope",
    });
  });

  it("rejects a challenge with malformed fields", () => {
    expect(
      parseInsufficientScopeChallenge({
        requiredScope: "read",
        resourceMetadataUrl: 42,
        errorDescription: null,
      }),
    ).toBeUndefined();
  });

  it("rejects malformed input while preserving a valid bare challenge", () => {
    expect(parseInsufficientScopeChallenge(undefined)).toBeUndefined();
    expect(parseInsufficientScopeChallenge("nope")).toBeUndefined();
    // A bare insufficient_scope is still a challenge.
    expect(parseInsufficientScopeChallenge({})).toEqual({});
    expect(parseInsufficientScopeChallenge({ requiredScope: 1 })).toBeUndefined();
  });
});

describe("getToolElicitationStatusApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isHostedModeMock.mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    isHostedModeMock.mockReturnValue(false);
  });

  it("throws a typed, actionable error when the status check fails", async () => {
    authFetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));

    const error = await getToolElicitationStatusApi("exec-1", "req-1").catch(
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(WebApiError);
    expect(error).toMatchObject({
      status: 503,
      code: null,
      message: "Couldn't check the tool request status. Reconnect to retry.",
    });
    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/mcp/tools/execution/exec-1/elicitation/req-1/status",
      {
        headers: expect.objectContaining({
          "X-MCP-Tools-Session": expect.any(String),
        }),
      },
    );
  });

  it("returns unavailable for 404 and preserves hosted null compatibility", async () => {
    authFetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));

    await expect(getToolExecutionResultApi("exec-404")).resolves.toEqual({
      status: "result_unavailable",
    });

    isHostedModeMock.mockReturnValue(true);
    await expect(getToolExecutionResultApi("exec-hosted")).resolves.toBeNull();
  });

  it("throws WebApiError for malformed or unrecognized 200 result bodies", async () => {
    for (const [index, body] of [
      "null",
      JSON.stringify({ status: "unknown" }),
      "not-json",
    ].entries()) {
      authFetchMock.mockResolvedValueOnce(
        new Response(body, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      const error = await getToolExecutionResultApi(
        "exec-invalid-" + index,
      ).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(WebApiError);
      expect(error).toMatchObject({ status: 200, code: null });
    }
  });
});

describe("getToolExecutionResultApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isHostedModeMock.mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    isHostedModeMock.mockReturnValue(false);
  });

  it("sends the originating tab session header for result retrieval", async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "elicitation_required",
          executionId: "exec/one",
          requestId: "req-1",
          request: { message: "Choose a date" },
          timestamp: "2026-12-04T00:00:00Z",
        }),
        { status: 202 },
      ),
    );
    authFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "pending" }), { status: 202 }),
    );

    await executeToolApi("server-1", "book_table", {});
    const resultSignal = new AbortController().signal;
    await getToolExecutionResultApi("exec/one", resultSignal);

    const expectedSession = toolsSessionHeaders()["X-MCP-Tools-Session"];
    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/mcp/tools/execute",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-MCP-Tools-Session": expectedSession,
        }),
      }),
    );
    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/mcp/tools/execution/exec%2Fone/result",
      {
        headers: { "X-MCP-Tools-Session": expectedSession },
        signal: resultSignal,
      },
    );
  });

  it("keeps the HTTP status in typed metadata with actionable recovery copy", async () => {
    authFetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));

    const error = await getToolExecutionResultApi("exec-1").catch(
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(WebApiError);
    expect(error).toMatchObject({
      status: 503,
      code: null,
      message:
        "Couldn't retrieve the tool result. The tool may have completed; reconnect to check the existing result.",
    });
  });

  it("narrows recovered auth challenges and normalized errors", async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "completed",
          result: { content: [] },
          authChallenge: { malformed: true },
        }),
        { status: 200 },
      ),
    );
    const completed = await getToolExecutionResultApi("exec-1");
    expect(completed).toMatchObject({ status: "completed" });
    expect(completed).not.toHaveProperty("authChallenge");

    authFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "failed",
          error: "failed",
          normalized: { malformed: true },
          insufficientScope: { requiredScope: 1 },
          authChallenge: { malformed: true },
        }),
        { status: 200 },
      ),
    );
    const failed = await getToolExecutionResultApi("exec-2");
    expect(failed).toEqual({ status: "failed", error: "failed" });
  });

  it("accepts the explicit oversized-result outcome", async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "result_too_large",
          maxBytes: 8 * 1024 * 1024,
          durationMs: 5,
        }),
        { status: 200 },
      ),
    );

    await expect(getToolExecutionResultApi("exec-oversize")).resolves.toEqual({
      status: "result_too_large",
      maxBytes: 8 * 1024 * 1024,
      durationMs: 5,
    });
  });
});

describe("respondToElicitationApi (SEP-2350 step-up on resume)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isHostedModeMock.mockReturnValue(false);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    isHostedModeMock.mockReturnValue(false);
  });

  it("forwards the insufficient_scope challenge when a resume fails with 403", async () => {
    authFetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "insufficient scope",
          mcpError: {
            insufficientScope: {
              requiredScope: "read write admin",
              resourceMetadataUrl: "https://rs.example/.well-known",
            },
          },
          normalized: {
            slug: "insufficient-scope",
            title: "Insufficient scope",
            oneLine: "The tool needs more scope.",
            docsAnchor: "#insufficient-scope",
            severity: "error",
            rawMessage: "insufficient scope",
            likelyCauses: [],
            nextSteps: [],
          },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await respondToElicitationApi("exec-1", "req-1", {
      action: "accept",
      content: {},
    });

    expect("error" in result && result.error).toBe("insufficient scope");
    expect(
      "insufficientScope" in result ? result.insufficientScope : undefined,
    ).toEqual({
      requiredScope: "read write admin",
      resourceMetadataUrl: "https://rs.example/.well-known",
      errorDescription: undefined,
    });
    // The describer block is preserved too, mirroring the /execute path.
    expect(
      "normalized" in result ? result.normalized : undefined,
    ).toMatchObject({ title: "Insufficient scope" });
  });

  it("preserves terminal-failure and auth metadata from response HTTP", async () => {
    const authChallenge = {
      source: "http_401",
      effectiveAuth: "oauth",
      facets: {
        challengeHeader: "bearer",
        hasResourceMetadata: false,
        hasScope: false,
        hasErrorParams: false,
      },
    };
    authFetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "tool failed after response",
          mcpError: { authChallenge },
        }),
        {
          status: 500,
          headers: {
            "Content-Type": "application/json",
            "X-MCP-Tools-Terminal-Failure": "true",
          },
        },
      ),
    );

    const result = await respondToElicitationApi("exec-1", "req-1", {
      action: "accept",
      content: {},
    });

    expect(result).toMatchObject({
      error: "tool failed after response",
      status: 500,
      terminalExecutionFailure: true,
      authChallenge,
    });
  });

  it("omits insufficientScope when a resume failure carries no challenge", async () => {
    authFetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "boom" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const result = await respondToElicitationApi("exec-1", "req-1", {
      action: "accept",
      content: {},
    });

    expect("error" in result && result.error).toBe("boom");
    expect("insufficientScope" in result).toBe(false);
  });
});

describe("attachToolMetadata", () => {
  it("copies inspector toolsMetadata onto matching tool _meta", () => {
    const result = attachToolMetadata({
      tools: [
        {
          name: "hidden_from_model",
          description: "App-only tool",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      toolsMetadata: {
        hidden_from_model: {
          ui: { visibility: ["app"] },
        },
      },
    } as ListToolsResultWithMetadata);

    expect(result.tools[0]._meta).toEqual({
      ui: { visibility: ["app"] },
    });
  });

  it("preserves tool-local _meta while adding inspector metadata", () => {
    const result = attachToolMetadata({
      tools: [
        {
          name: "render_chart",
          description: "Render chart",
          inputSchema: { type: "object", properties: {} },
          _meta: { existing: true },
        },
      ],
      toolsMetadata: {
        render_chart: {
          ui: {
            resourceUri: "ui://chart/widget.html",
            visibility: ["model", "app"],
          },
        },
      },
    } as ListToolsResultWithMetadata);

    expect(result.tools[0]._meta).toEqual({
      existing: true,
      ui: {
        resourceUri: "ui://chart/widget.html",
        visibility: ["model", "app"],
      },
    });
  });

  it("merges nested ui metadata instead of replacing it", () => {
    const result = attachToolMetadata({
      tools: [
        {
          name: "render_chart",
          description: "Render chart",
          inputSchema: { type: "object", properties: {} },
          _meta: {
            ui: { resourceUri: "ui://chart/widget.html" },
          },
        },
      ],
      toolsMetadata: {
        render_chart: {
          ui: { visibility: ["app"] },
        },
      },
    } as ListToolsResultWithMetadata);

    expect(result.tools[0]._meta).toEqual({
      ui: {
        resourceUri: "ui://chart/widget.html",
        visibility: ["app"],
      },
    });
  });
});
