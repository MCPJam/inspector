import { describe, expect, it } from "vitest";
import {
  handOverPrompt,
  handOverRounds,
  roundChanges,
  serverChanges,
  type HandOverRanWith,
  type MockDefinition,
  type ServerListing,
} from "../definition.js";

const listing: ServerListing = {
  instructions: "Docs server.",
  tools: [
    {
      name: "search_docs",
      description: "Searches docs.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words to find." },
          limit: { type: "number" },
        },
      },
    },
    {
      name: "get_page",
      description: "Reads a page.",
      inputSchema: { type: "object" },
    },
    { name: "old_name", description: "Old.", inputSchema: { type: "object" } },
  ],
  prompts: [{ name: "summarize", description: "Summarize a page." }],
};
// The listing with a tool that has no description; search_docs' "limit" has none either.
const withUndescribedTool: ServerListing = {
  ...listing,
  tools: [
    ...(listing.tools ?? []),
    { name: "list_pages", inputSchema: { type: "object" } },
  ],
};

describe("roundChanges", () => {
  it("reads the value before a round from the real server when the mock did not state it", () => {
    const after: MockDefinition = {
      tools: { search_docs: { description: "Search the docs by keyword." } },
    };
    expect(roundChanges({}, after, listing)).toEqual([
      {
        target: "tool",
        name: "search_docs",
        path: "tools.search_docs.description",
        kind: "added",
        summary: 'Changed the description of "search_docs"',
        before: "Searches docs.",
        beforeFrom: "server",
        after: "Search the docs by keyword.",
        afterFrom: "mock",
      },
    ]);
  });

  it("compares with the earlier version, and a field the round stopped stating goes back to the real value", () => {
    const before: MockDefinition = {
      tools: {
        search_docs: { description: "First try." },
        get_page: { title: "Page" },
      },
    };
    const after: MockDefinition = {
      tools: { search_docs: { description: "Second try." } },
    };
    const changes = roundChanges(before, after, listing);
    expect(
      changes.map((c) => [
        c.path,
        c.kind,
        c.before,
        c.beforeFrom,
        c.after,
        c.afterFrom,
      ])
    ).toEqual([
      ["tools.get_page.title", "removed", "Page", "mock", undefined, undefined],
      [
        "tools.search_docs.description",
        "changed",
        "First try.",
        "mock",
        "Second try.",
        "mock",
      ],
    ]);
  });

  it("reads a parameter's real description from the tool's input schema", () => {
    const after: MockDefinition = {
      tools: {
        search_docs: {
          params: { query: { description: "Two or three keywords." } },
        },
      },
    };
    const [change] = roundChanges(undefined, after, listing);
    expect(change).toMatchObject({
      path: "tools.search_docs.params.query.description",
      before: "Words to find.",
      beforeFrom: "server",
    });
  });

  it("says a round gave a description where neither the mock nor the real server had one", () => {
    const after: MockDefinition = {
      tools: {
        search_docs: {
          params: { limit: { description: "At most this many results." } },
        },
        list_pages: { description: "Lists every page." },
      },
    };
    const summaries = (read?: ServerListing) =>
      roundChanges({}, after, read).map((c) => [c.summary, c.before]);
    expect(summaries(withUndescribedTool)).toEqual([
      ['Gave "list_pages" a description', undefined],
      ['Gave the parameter "limit" of "search_docs" a description', undefined],
    ]);
    // Unread, the real server may well have one, so the change list's words stand.
    expect(summaries(undefined)).toEqual([
      ['Changed the description of "list_pages"', undefined],
      [
        'Rewrote the description of the parameter "limit" of "search_docs"',
        undefined,
      ],
    ]);
  });

  it("reads each side's real value from the tool that side answered as", () => {
    const before: MockDefinition = {
      tools: { alias: { answer: { tool: "search_docs" } } },
    };
    const after: MockDefinition = {
      tools: {
        alias: { answer: { tool: "get_page" }, description: "Reads one page." },
      },
    };
    const change = roundChanges(before, after, listing).find(
      (c) => c.path === "tools.alias.description"
    );
    expect(change).toMatchObject({
      before: "Searches docs.",
      beforeFrom: "server",
      after: "Reads one page.",
    });
  });

  it("leaves the value before out when the listing is not readable", () => {
    const after: MockDefinition = { instructions: "Use search_docs first." };
    const [change] = roundChanges({}, after);
    expect(change).toEqual({
      target: "server",
      path: "instructions",
      kind: "added",
      summary: "Changed the server's instructions",
      after: "Use search_docs first.",
      afterFrom: "mock",
    });
  });
});

describe("serverChanges", () => {
  it("gives each field's real value now and the value to set", () => {
    const best: MockDefinition = {
      instructions: "Use search_docs first.",
      tools: {
        search_docs: {
          description: "Search the docs by keyword.",
          params: {
            limit: { fixed: 5 },
            query: { description: "Two or three keywords." },
          },
          annotations: { readOnlyHint: true },
        },
      },
    };
    expect(serverChanges({}, best, listing)).toEqual([
      {
        target: "server",
        path: "instructions",
        instruction: "Change the server's instructions.",
        now: "Docs server.",
        to: "Use search_docs first.",
      },
      {
        target: "tool",
        name: "search_docs",
        path: "tools.search_docs.annotations.readOnlyHint",
        instruction:
          'Set the "readOnlyHint" annotation of the tool "search_docs".',
        to: true,
      },
      {
        target: "tool",
        name: "search_docs",
        path: "tools.search_docs.description",
        instruction: 'Change the description of the tool "search_docs".',
        now: "Searches docs.",
        to: "Search the docs by keyword.",
      },
      {
        target: "tool",
        name: "search_docs",
        path: "tools.search_docs.params.limit.fixed",
        instruction:
          'Remove the parameter "limit" from the tool "search_docs", and use this value for it in the server.',
        now: { type: "number" },
        to: 5,
      },
      {
        target: "tool",
        name: "search_docs",
        path: "tools.search_docs.params.query.description",
        instruction:
          'Change the description of the parameter "query" of the tool "search_docs".',
        now: "Words to find.",
        to: "Two or three keywords.",
      },
    ]);
  });

  it("asks to give a description the real server lacks, and to change one it may have when unread", () => {
    const best: MockDefinition = {
      tools: {
        search_docs: {
          params: { limit: { description: "At most this many results." } },
        },
        list_pages: { description: "Lists every page." },
      },
    };
    const instructions = (read?: ServerListing) =>
      serverChanges({}, best, read).map((c) => c.instruction);
    expect(instructions(withUndescribedTool)).toEqual([
      'Give the tool "list_pages" this description.',
      'Give the parameter "limit" of the tool "search_docs" this description.',
    ]);
    expect(instructions(undefined)).toEqual([
      'Change the description of the tool "list_pages".',
      'Change the description of the parameter "limit" of the tool "search_docs".',
    ]);
  });

  it("asks to change, not add, an item whose family the saved listing left out", () => {
    // A large listing is saved with its tools only.
    const toolsOnly: ServerListing = { tools: listing.tools };
    const best: MockDefinition = {
      prompts: {
        summarize: { description: "Summarize one page in three lines." },
      },
    };
    expect(
      serverChanges({}, best, toolsOnly).map((c) => [c.instruction, c.now])
    ).toEqual([
      ['Change the description of the prompt "summarize".', undefined],
    ]);
  });

  it("marks saved answers and a tool the server lacks as stand-ins", () => {
    const cases = [
      {
        when: { path: "/missing" },
        result: { content: [{ type: "text", text: "No such page." }] },
      },
    ];
    const best: MockDefinition = {
      tools: {
        get_page: { answer: { from: "saved", cases } },
        list_pages: {
          description: "Lists pages.",
          inputSchema: { type: "object" },
          answer: { from: "saved", cases: [{ result: { content: [] } }] },
        },
      },
    };
    const changes = serverChanges(undefined, best, listing);
    expect(changes.map((c) => [c.path, c.instruction, c.standIn])).toEqual([
      [
        "tools.get_page.answer.cases",
        'Make the tool "get_page" answer as these saved cases did: each is an input it matched and the result the mock returned.',
        true,
      ],
      [
        "tools.list_pages",
        'Add the tool "list_pages". The mock answered its calls by itself, so write the code its answers describe.',
        true,
      ],
    ]);
    expect(changes[0]?.to).toEqual(cases);
  });

  it("says a rename once, reading the renamed tool's real values", () => {
    const best: MockDefinition = {
      tools: {
        old_name: { hidden: true },
        new_name: { description: "Clearer.", answer: { tool: "old_name" } },
      },
    };
    expect(
      serverChanges({}, best, listing).map((c) => [c.instruction, c.now, c.to])
    ).toEqual([
      ['Rename the tool "old_name" to "new_name".', "old_name", "new_name"],
      ['Change the description of the tool "new_name".', "Old.", "Clearer."],
    ]);
  });

  it("hides, changes prompts, and leaves out the records a mock starts from", () => {
    const best: MockDefinition = {
      tools: { get_page: { hidden: true } },
      prompts: {
        summarize: { description: "Summarize one page in three lines." },
      },
      seed: { pages: { a: { title: "A" } } },
    };
    expect(
      serverChanges({}, best, listing).map((c) => [c.instruction, c.now])
    ).toEqual([
      ['Stop listing the tool "get_page".', undefined],
      [
        'Change the description of the prompt "summarize".',
        "Summarize a page.",
      ],
    ]);
  });

  it("asks for nothing where the best mock follows the real server again", () => {
    const base: MockDefinition = { instructions: "Old." };
    expect(serverChanges(base, {}, listing)).toEqual([]);
  });
});

describe("handOverPrompt", () => {
  it("is empty when nothing was kept", () => {
    expect(
      handOverPrompt({ serverName: "docs", keptRounds: [], changes: [] })
    ).toBe("");
  });

  it("names the server, the kept rounds and each change with its values", () => {
    const changes = serverChanges(
      {},
      {
        tools: {
          search_docs: { description: "Search the docs by keyword." },
          get_page: {
            answer: { from: "saved", cases: [{ result: { content: [] } }] },
          },
        },
      },
      listing
    );
    const prompt = handOverPrompt({
      serverName: "docs",
      ranWith: {
        clientName: " Claude Code ",
        models: [
          "anthropic/claude-sonnet-4.5",
          " openai/gpt-5",
          "anthropic/claude-sonnet-4.5",
        ],
      },
      keptRounds: [
        { number: 1, summary: "Clearer search description" },
        { number: 3, summary: "Answer missing pages", byMember: true },
      ],
      changes,
      suiteId: "suite_1",
      bestRunId: "run_9",
    });
    expect(prompt).toContain('Change the MCP server "docs" in its source code');
    expect(prompt).toContain(
      "run with anthropic/claude-sonnet-4.5 and openai/gpt-5 on Claude Code."
    );
    expect(prompt).toContain(
      "Kept: round 1 (Clearer search description) and round 3 (Answer missing pages)."
    );
    expect(prompt).toContain("A member selected round 3.");
    expect(prompt).toContain(
      "Keeping a change does not prove it improves performance."
    );
    expect(prompt).not.toMatch(
      /did better|beat the noise|gain holds|held for one/
    );
    expect(prompt).toContain('1. (stand-in) Make the tool "get_page" answer');
    expect(prompt).toContain(
      '2. Change the description of the tool "search_docs".\n   Now:\n   ```\n   Searches docs.\n   ```\n   Change to:\n   ```\n   Search the docs by keyword.\n   ```'
    );
    expect(prompt).toContain(
      "Changes marked (stand-in) were answered by the mock itself"
    );
    expect(prompt).toContain(
      "`mcpjam cloud eval run --suite suite_1` and compare it with the climb's best run, run_9."
    );
    expect(prompt).not.toContain("—");
  });

  it("says what the rounds ran with as far as the run recorded it", () => {
    const changes = serverChanges(
      {},
      {
        tools: { search_docs: { description: "Search the docs by keyword." } },
      },
      listing
    );
    const intro = (ranWith?: HandOverRanWith) =>
      handOverPrompt({
        serverName: "docs",
        ranWith,
        keptRounds: [{ number: 1, summary: "Clearer search" }],
        changes,
      }).split("\n")[2];
    expect(intro({ clientName: "Cursor" })).toContain(
      "on a mock, run with Cursor. Kept:"
    );
    expect(intro({ models: ["openai/gpt-5"] })).toContain(
      "on a mock, run with openai/gpt-5. Kept:"
    );
    expect(intro({ clientName: " ", models: [" "] })).toContain(
      "on a mock. Kept:"
    );
    expect(intro()).toContain("on a mock. Kept:");
  });
});

describe("handOverRounds", () => {
  const round = (
    number: number,
    against: number,
    extra: Record<string, unknown> = {}
  ) => ({
    number,
    kind: number === 0 ? ("baseline" as const) : ("change" as const),
    runId: `run_${number}`,
    againstRunId: against < 0 ? "run_real" : `run_${against}`,
    status: "settled",
    summary: `Change ${number}`,
    mockServerId: "mock_1",
    mockVersion: number + 1,
    ...extra,
  });

  it("follows each round back from the best to round 0", () => {
    const rounds = [
      round(0, -1),
      round(1, 0, { verdict: "kept" }),
      round(2, 1, { verdict: "reverted" }),
      round(3, 1, { verdict: "kept" }),
    ];
    const picked = handOverRounds(rounds, "run_3");
    expect(picked.best?.number).toBe(3);
    expect(picked.base?.number).toBe(0);
    expect(picked.kept.map((r) => r.number)).toEqual([1, 3]);
    expect(picked.keptElsewhere).toEqual([]);
  });

  it("lists a round a member kept after later rounds ran without it apart", () => {
    const rounds = [
      round(0, -1),
      round(1, 0, { verdict: "kept" }),
      round(2, 1, { verdict: "kept", decidedBy: "member" }),
      round(3, 1, { verdict: "kept" }),
    ];
    const picked = handOverRounds(rounds, "run_3");
    expect(picked.kept.map((r) => r.number)).toEqual([1, 3]);
    expect(picked.keptElsewhere.map((r) => r.number)).toEqual([2]);
  });

  it("lists a round on the best mock's line that a member reverted since", () => {
    const rounds = [
      round(0, -1),
      round(1, 0, { verdict: "reverted", decidedBy: "member" }),
      round(2, 1, { verdict: "kept" }),
    ];
    const picked = handOverRounds(rounds, "run_2");
    expect(picked.kept.map((r) => r.number)).toEqual([2]);
    expect(picked.revertedInside.map((r) => r.number)).toEqual([1]);
  });

  it("covers nothing when the best run's round is not kept", () => {
    const picked = handOverRounds(
      [round(0, -1), round(1, 0, { verdict: "reverted" })],
      "run_1"
    );
    expect(picked.best?.number).toBe(1);
    expect(picked.kept).toEqual([]);
  });

  it("covers no change round while round 0 is the best", () => {
    const picked = handOverRounds(
      [round(0, -1), round(1, 0, { verdict: "reverted" })],
      "run_0"
    );
    expect(picked.best?.number).toBe(0);
    expect(picked.kept).toEqual([]);
  });

  it("ignores a best run whose round has not settled", () => {
    const picked = handOverRounds(
      [round(0, -1, { status: "running" })],
      "run_0"
    );
    expect(picked.best).toBeUndefined();
    expect(picked.base).toBeUndefined();
  });
});
