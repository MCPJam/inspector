import { describe, expect, it } from "vitest";
import type { ToolCall } from "@/shared/eval-matching";
import type { PromptTurn } from "@/shared/steps";
import { evaluateMultiTurnResults } from "../types";
import {
  pageToolEvidence,
  toolNamesNamedByCase,
} from "../page-tool-evidence.js";

const call = (
  toolName: string,
  args: Record<string, unknown> = {},
): ToolCall => ({
  toolName,
  arguments: args,
});

const PAGE_TOOL_NAMES = new Map([
  ["webmcp_mcpjam_synthetic_echo", "mcpjam_synthetic_echo"],
  // A site name the sanitizer had to change: the map, not string logic, says
  // which page tool the model called.
  ["webmcp_add_to_cart", "add-to-cart"],
]);

describe("pageToolEvidence", () => {
  it("names a first-class page tool call by the site's own name", () => {
    expect(
      pageToolEvidence([[call("webmcp_add_to_cart", { sku: "a1" })]], {
        pageToolNames: PAGE_TOOL_NAMES,
        namedByChecks: new Set(),
      }),
    ).toEqual([[call("add-to-cart", { sku: "a1" })]]);
  });

  it("names a generic invoke by the tool and input it carried", () => {
    expect(
      pageToolEvidence(
        [
          [
            call("browser_webmcp_invoke", {
              toolName: "mcpjam_synthetic_echo",
              input: { text: "hi" },
            }),
            call("browser_webmcp_invoke", { input: { text: "no name" } }),
          ],
        ],
        { pageToolNames: PAGE_TOOL_NAMES, namedByChecks: new Set() },
      ),
    ).toEqual([
      [
        call("mcpjam_synthetic_echo", { text: "hi" }),
        call("browser_webmcp_invoke", { input: { text: "no name" } }),
      ],
    ]);
  });

  it("drops look-only browser calls unless a check names them", () => {
    const calls = [
      [
        call("browser_observe"),
        call("browser_webmcp_tools"),
        call("browser_navigate", { url: "https://shop.example.com/" }),
      ],
    ];
    expect(
      pageToolEvidence(calls, {
        pageToolNames: PAGE_TOOL_NAMES,
        namedByChecks: new Set(),
      }),
    ).toEqual([
      [call("browser_navigate", { url: "https://shop.example.com/" })],
    ]);
    expect(
      pageToolEvidence(calls, {
        pageToolNames: PAGE_TOOL_NAMES,
        namedByChecks: new Set(["browser_observe"]),
      })[0]?.map((c) => c.toolName),
    ).toEqual(["browser_observe", "browser_navigate"]);
  });
});

describe("a check on a page tool, graded by the real matcher", () => {
  const turns: PromptTurn[] = [
    {
      id: "turn-1",
      prompt: "Echo hello with the page's echo tool",
      expectedToolCalls: [
        { toolName: "mcpjam_synthetic_echo", arguments: { text: "hello" } },
      ],
    },
  ];

  it("passes on the site's name, with looking at the page not counted as extra", () => {
    const folded = pageToolEvidence(
      [
        [
          call("browser_observe"),
          call("webmcp_mcpjam_synthetic_echo", { text: "hello" }),
        ],
      ],
      {
        pageToolNames: PAGE_TOOL_NAMES,
        namedByChecks: toolNamesNamedByCase({ promptTurns: turns }),
      },
    );

    const result = evaluateMultiTurnResults(turns, folded, false, {
      argumentMatching: "partial",
      maxExtraToolCalls: 0,
    });

    expect(result.passed).toBe(true);
    expect(result.toolsCalled.map((c) => c.toolName)).toEqual([
      "mcpjam_synthetic_echo",
    ]);
  });

  it("fails when the page tool was never called", () => {
    const folded = pageToolEvidence([[call("browser_observe")]], {
      pageToolNames: PAGE_TOOL_NAMES,
      namedByChecks: new Set(),
    });

    const result = evaluateMultiTurnResults(turns, folded, false, {
      argumentMatching: "partial",
    });

    expect(result.passed).toBe(false);
    expect(result.missing.map((c) => c.toolName)).toEqual([
      "mcpjam_synthetic_echo",
    ]);
  });
});

describe("toolNamesNamedByCase", () => {
  it("collects every tool a case names: expected calls, assertions and steps", () => {
    expect(
      [
        ...toolNamesNamedByCase({
          expectedToolCalls: [{ toolName: "search" }],
          promptTurns: [
            { expectedToolCalls: [{ toolName: "browser_observe" }] },
          ],
          steps: [
            {
              kind: "assert",
              assertion: { type: "toolCalledAtLeastOnce", toolName: "echo" },
            },
          ],
          assertions: [
            {
              type: "onlyToolsCalled",
              toolNames: ["echo", "browser_navigate"],
            },
          ],
        }),
      ].sort(),
    ).toEqual(["browser_navigate", "browser_observe", "echo", "search"]);
  });
});
