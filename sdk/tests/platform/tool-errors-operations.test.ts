import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  getToolErrorsOperation,
  mergeToolErrorPages,
  type PlatformToolErrorGroup,
  type PlatformToolErrors,
} from "../../src/platform/index.js";
import {
  MODEL_TEXT_CAP,
  toolSuccess,
} from "../../src/internal/mcp-surface.js";

const PROJECT = {
  id: "project-1",
  name: "Records",
  organizationId: "org-1",
  updatedAt: 1,
};

function group(
  overrides: Partial<PlatformToolErrorGroup> = {}
): PlatformToolErrorGroup {
  return {
    client: {
      id: "target_codex",
      name: "Codex",
      model: null,
      harness: "codex",
    },
    server: "srv_records",
    tool: "list_records",
    stoppedAt: "tool",
    cause: "agent_arguments",
    basis: "stored_schema",
    calls: 2,
    sessions: 1,
    recovered: 1,
    arguments: [{ path: "limit", advertised: { maximum: 100 } }],
    example: {
      sessionId: "s_1",
      toolCallId: "call_1",
      turn: 0,
      arguments: '{"limit":500}',
      error: "limit is too big",
      reachedServer: true,
    },
    ...overrides,
  };
}

function page(
  groups: PlatformToolErrorGroup[],
  coverage: Partial<PlatformToolErrors["coverage"]> = {},
  nextCursor?: string
): PlatformToolErrors {
  return {
    run: { kind: "swarm", id: "sr_1" },
    groups,
    groupsOmitted: 0,
    coverage: {
      sessionsTotal: 4,
      sessionsRead: 2,
      sessionsUnreadable: 0,
      failedCalls: groups.reduce((sum, g) => sum + g.calls, 0),
      unknownToolCalls: 0,
      complete: nextCursor === undefined,
      ...coverage,
    },
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

/** A real client over a fetch that records each request. */
function recordingClient(answer: PlatformToolErrors) {
  const requests: Array<{ path: string; query: Record<string, string> }> = [];
  const fetchMock = vi.fn(async (input: unknown) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: [PROJECT] });
    }
    requests.push({
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
    });
    return Response.json(answer);
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, requests };
}

describe("get_tool_errors", () => {
  it("reads one page of the named run and says what the counts cover", async () => {
    const { client, requests } = recordingClient(page([group()], {}, "c2"));
    const result = await getToolErrorsOperation.execute(
      { swarmRun: "sr_1", cursor: "c1", sessionLimit: 2 },
      { client }
    );
    expect(requests).toEqual([
      {
        path: "/api/v1/projects/project-1/tool-errors",
        query: { swarmRunId: "sr_1", cursor: "c1", sessionLimit: "2" },
      },
    ]);
    expect(result.toolErrors.nextCursor).toBe("c2");
    expect(result.pageNote).toBe(
      "These groups and counts cover the 2 sessions this page read of the run's 4. Pass nextCursor as cursor to read the next page, then add the counts of groups with the same client (id, model and harness), server, tool, stoppedAt and cause. The sums are exact unless a page you add has groupsOmitted above 0; then they are lower bounds."
    );
  });

  it("keeps the note and cursor in a text result cut at the model's cap", async () => {
    const groups = Array.from({ length: 200 }, (_, i) =>
      group({ tool: `list_records_${i}`, calls: 200 - i })
    );
    const { client } = recordingClient(page(groups, {}, "c2"));
    const result = await getToolErrorsOperation.execute(
      { swarmRun: "sr_1" },
      { client }
    );
    const text = toolSuccess(result).content[0]!.text;
    expect(text.length).toBeGreaterThan(MODEL_TEXT_CAP);
    expect(text).toContain(result.pageNote);
    expect(text).toContain('"nextCursor": "c2"');
    expect(Object.keys(result.toolErrors).at(-1)).toBe("groups");
  });

  it("says when a page left groups out, so sums across pages are lower bounds", async () => {
    const { client } = recordingClient({
      ...page([], {}, "c2"),
      groupsOmitted: 3,
    });
    const result = await getToolErrorsOperation.execute(
      { swarmRun: "sr_1" },
      { client }
    );
    expect(result.pageNote).toBe(
      "These groups and counts cover the 2 sessions this page read of the run's 4. 3 more groups past this page's 200 are counted only in groupsOmitted, so a group left out here can show up on another page without these calls, and counts added across pages that include this one are lower bounds. Pass nextCursor as cursor to read the next page, then add the counts of groups with the same client (id, model and harness), server, tool, stoppedAt and cause. The sums are exact unless a page you add has groupsOmitted above 0; then they are lower bounds."
    );
  });

  it("says a finished read left the omitted groups out of this response", async () => {
    const { client } = recordingClient({ ...page([]), groupsOmitted: 3 });
    const result = await getToolErrorsOperation.execute(
      { swarmRun: "sr_1", cursor: "c1" },
      { client }
    );
    expect(result.pageNote).toBe(
      "These groups and counts cover the 2 sessions this page read of the run's 4. 3 more groups past this page's 200 are counted only in groupsOmitted and left out of this response, so counts added across earlier pages and this one are lower bounds. No sessions remain after it."
    );
  });

  it("reads an eval run", async () => {
    const { client, requests } = recordingClient(page([], {}));
    const result = await getToolErrorsOperation.execute(
      { evalRun: "run_1" },
      { client }
    );
    expect(requests[0]?.query).toEqual({ evalRunId: "run_1" });
    expect(result.pageNote).toMatch(/No sessions remain after it\.$/);
  });

  it.each([{}, { swarmRun: "sr_1", evalRun: "run_1" }])(
    "refuses %j before any request",
    async (input) => {
      const { client, requests } = recordingClient(page([]));
      await expect(
        getToolErrorsOperation.execute(input, { client })
      ).rejects.toThrow("Name exactly one of swarmRun or evalRun.");
      expect(requests).toEqual([]);
    }
  );
});

describe("mergeToolErrorPages", () => {
  it("adds groups with the same key and keeps the first example", () => {
    const first = page(
      [group(), group({ tool: "get_quota", cause: "rate_limit", calls: 1 })],
      { unknownToolCalls: 1 },
      "c2"
    );
    const second = page(
      [
        group({
          calls: 3,
          sessions: 2,
          recovered: 2,
          arguments: [
            { path: "limit", advertised: { maximum: 100 } },
            { path: "sort", advertisedTruncated: true },
          ],
          example: { ...group().example, sessionId: "s_9" },
        }),
      ],
      { sessionsUnreadable: 1 }
    );
    const merged = mergeToolErrorPages([first, second]);
    expect(merged.groups.map((g) => [g.tool, g.calls])).toEqual([
      ["list_records", 5],
      ["get_quota", 1],
    ]);
    expect(merged.groups[0]).toMatchObject({
      sessions: 3,
      recovered: 3,
      example: { sessionId: "s_1" },
      arguments: [{ path: "limit" }, { path: "sort" }],
    });
    expect(merged.coverage).toEqual({
      sessionsTotal: 4,
      sessionsRead: 4,
      sessionsUnreadable: 1,
      failedCalls: 6,
      unknownToolCalls: 1,
      complete: true,
    });
    expect(merged.nextCursor).toBeUndefined();
  });

  it("keeps groups of different clients apart and does not change its input", () => {
    const first = page([group()]);
    const other = group({
      client: {
        id: "target_claude",
        name: "Claude Code",
        model: null,
        harness: "claude-code",
      },
    });
    const merged = mergeToolErrorPages([first, page([other])]);
    expect(merged.groups).toHaveLength(2);
    expect(first.groups[0]?.calls).toBe(2);
  });

  it("says the counts are exact when no page left groups out", () => {
    expect(
      mergeToolErrorPages([page([group()]), page([group()])]).countsExact
    ).toBe(true);
  });

  it("marks the counts as lower bounds when a group past one page's cap shows up on another", () => {
    // Page 1 left this group's 2 calls out past its 200; page 2 lists it.
    const first = { ...page([]), groupsOmitted: 1 };
    const merged = mergeToolErrorPages([first, page([group()])]);
    expect(merged.groups[0]?.calls).toBe(2);
    expect(merged.groupsOmitted).toBe(1);
    expect(merged.countsExact).toBe(false);
  });

  it("keeps one page's counts exact even when it left groups out", () => {
    const only = { ...page([group()]), groupsOmitted: 3 };
    expect(mergeToolErrorPages([only]).countsExact).toBe(true);
  });
});
