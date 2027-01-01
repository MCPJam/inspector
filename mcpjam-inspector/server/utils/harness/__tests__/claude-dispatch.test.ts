import { expect, it } from "vitest";
import {
  claudeInventorySchema,
  compactInventory,
} from "@/shared/claude-inventory";
import { limitInventory, projectDispatch } from "../claude-dispatch.js";

it("keeps 32 ordered retries under 4 KiB without aliasing different metadata", () => {
  const entries = Array.from({ length: 27 }, (_, i) => ({ name: "tool" + i }));
  const attempts = Array.from(
    { length: 32 },
    (_, i) =>
      projectDispatch(
        JSON.stringify({
          tools:
            i === 1
              ? [{ ...entries[0], defer_loading: true }, ...entries.slice(1)]
              : entries,
        }),
        crypto.randomUUID(),
      )!,
  );
  const compact = compactInventory(
    limitInventory({ source: "local", attempts }),
  );
  expect(JSON.stringify(compact).length).toBeLessThanOrEqual(4096);
  expect(compact.attempts[2].entries).toBe(0);
  expect(claudeInventorySchema.parse(compact).attempts).toEqual(attempts);
  compact.attempts[3].entries = 2;
  expect(claudeInventorySchema.safeParse(compact).success).toBe(false);
});

it("keeps protocol references without claiming empty definitions", () => {
  const block = { type: "tool_reference", tool_name: "Read" };
  const request = { messages: [{ content: [block] }] };
  expect(projectDispatch(JSON.stringify(request), "a")).toEqual({
    id: "a",
    entries: [["reference", "Read"]],
  });
  expect(projectDispatch(JSON.stringify({ tools: [] }), "b")?.empty).toBe(true);
  expect(projectDispatch(JSON.stringify({ tools: {} }), "c")).toBeUndefined();
});

// Tool shapes that Codex 0.163.0 and Copilot CLI 1.0.92 send to /v1/responses.
it("lists OpenAI tools, including a namespace and a built-in", () => {
  const request = {
    messages: [{ content: [{ type: "tool_reference", tool_name: "Read" }] }],
    tools: [
      { type: "function", name: "exec_command", strict: false },
      {
        type: "namespace",
        name: "multi_agent_v1",
        tools: [
          { type: "function", name: "spawn_agent" },
          { type: "function", name: "wait_agent", defer_loading: true },
        ],
      },
      { type: "web_search", external_web_access: true },
      { type: "function", function: { name: "bash" } },
      { type: "custom", custom: { name: "apply_patch" } },
    ],
  };
  expect(projectDispatch(JSON.stringify(request), "a", "openai")).toEqual({
    id: "a",
    entries: [
      ["inline", "exec_command"],
      ["inline", "multi_agent_v1.spawn_agent"],
      ["deferred", "multi_agent_v1.wait_agent"],
      ["inline", "web_search"],
      ["inline", "bash"],
      ["inline", "apply_patch"],
    ],
  });
});

it("reads additional and discovered tools only from structured OpenAI input items", () => {
  const item = {
    type: "additional_tools",
    role: "developer",
    tools: [
      {
        type: "namespace",
        name: "functions",
        tools: [
          { type: "custom", name: "exec" },
          { type: "function", name: "wait" },
        ],
      },
    ],
  };
  const input = [
    { type: "message", role: "user", content: [item] },
    { type: "function_call_output", tools: [{ name: "skip" }] },
    {
      type: "tool_search_output",
      tools: [
        {
          type: "namespace",
          name: "crm",
          tools: [{ type: "function", name: "lookup", defer_loading: true }],
        },
      ],
    },
    item,
    { ...item, tools: [{ type: "web_search" }] },
  ];
  const project = (tools?: unknown[]) =>
    projectDispatch(JSON.stringify({ tools, input }), "a", "openai");
  const entries = [
    ["deferred", "crm.lookup"],
    ["inline", "functions.exec"],
    ["inline", "functions.wait"],
    ["inline", "web_search"],
  ];
  expect(project()).toEqual({ id: "a", entries });
  expect(project([])).toEqual({ id: "a", entries });
  expect(project([{ type: "function", name: "echo" }])?.entries).toEqual([
    ["inline", "echo"],
    ...entries,
  ]);
  expect(projectDispatch(JSON.stringify({ input }), "a")).toBeUndefined();
});

it("reports what it cannot name as a gap", () => {
  const project = (tools: unknown[], wire?: "openai") =>
    projectDispatch(JSON.stringify({ tools }), "a", wire);
  const namespace = { type: "namespace", name: "outer" };
  expect(project([{ ...namespace, tools: [] }], "openai")).toEqual({
    id: "a",
    entries: [],
    empty: true,
  });
  expect(project([namespace], "openai")?.partial).toBe(true);
  expect(project([{ type: "function" }], "openai")?.partial).toBe(true);
  expect(project([{ type: "custom" }], "openai")?.partial).toBe(true);
  expect(
    project([{ ...namespace, tools: [{ ...namespace, tools: [] }] }], "openai")
      ?.partial,
  ).toBe(true);
  // An Anthropic tool always has a name, so its type never stands in for one.
  expect(project([{ type: "custom" }])?.partial).toBe(true);
});

it("preserves a partial attempt when the input scan stops before any tools", () => {
  const input: unknown[] = Array(2048).fill({ type: "message" });
  const project = () =>
    projectDispatch(JSON.stringify({ input }), "a", "openai");
  expect(project()).toBeUndefined();
  input.push({ type: "additional_tools", tools: [{ name: "echo" }] });
  expect(project()).toEqual({ id: "a", entries: [], partial: true });
});
