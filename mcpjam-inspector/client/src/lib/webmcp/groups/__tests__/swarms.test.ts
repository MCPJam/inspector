/**
 * The swarms group's own contract: exact tool set, honest annotations (the
 * destructive set is exactly the launch tool and its old name: it fans out
 * sessions and spends quota), dispatch shapes, and the billing/quota command
 * error passing through as a tool error. The 402→"execution_failed" mapping
 * itself lives in SwarmsTab's handler (see SwarmsTab.agent.test.tsx).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InspectorCommandResponse } from "@/shared/inspector-command.js";

const { dispatchInspectorCommandMock } = vi.hoisted(() => ({
  dispatchInspectorCommandMock: vi.fn(),
}));

vi.mock("../../ui-actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../ui-actions")>();
  return { ...actual, dispatchInspectorCommand: dispatchInspectorCommandMock };
});

import { buildSwarmsUiTools } from "../swarms";

const SWARMS_TOOL_NAMES = [
  "ui_create_persona",
  "ui_open_journey_form",
  "ui_launch_goal_run",
  "ui_launch_swarm_run",
];

/** The tool that launches one goal, under its name and its old name. */
const LAUNCH_TOOL_NAMES = ["ui_launch_goal_run", "ui_launch_swarm_run"];

function getTool(name: string) {
  const tool = buildSwarmsUiTools().find((t) => t.name === name);
  if (!tool) throw new Error(`swarms group is missing ${name}`);
  return tool;
}

function success(result: unknown): InspectorCommandResponse {
  return { id: "cmd-1", status: "success", result };
}

describe("buildSwarmsUiTools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dispatchInspectorCommandMock.mockResolvedValue(success({ status: "ok" }));
  });

  it("builds exactly the swarms tools", () => {
    expect(buildSwarmsUiTools().map((t) => t.name)).toEqual(SWARMS_TOOL_NAMES);
  });

  it("annotates every tool completely and honestly", () => {
    // create persona: direct low-entropy commit, stays inside MCPJam, creates
    // a new row each time → not idempotent.
    expect(getTool("ui_create_persona").annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    // open journey form: prepares only (prefill-over-commit), no spend.
    expect(getTool("ui_open_journey_form").annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    // launch: fans out sessions, spends quota, drives real MCP traffic →
    // destructive + open-world, and a deliberate re-invocation is a new run.
    for (const name of LAUNCH_TOOL_NAMES) {
      expect(getTool(name).annotations, name).toEqual({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      });
    }
    for (const tool of buildSwarmsUiTools()) {
      expect(tool.readOnly).toBe(tool.annotations?.readOnlyHint);
    }
  });

  it("gates exactly the launch tool behind the destructive approval pill", () => {
    const destructive = buildSwarmsUiTools()
      .filter((tool) => tool.annotations?.destructiveHint === true)
      .map((tool) => tool.name);
    expect(destructive).toEqual(LAUNCH_TOOL_NAMES);
  });

  it("launch declares its spend in the description", () => {
    for (const name of LAUNCH_TOOL_NAMES) {
      expect(getTool(name).description, name).toMatch(/spend/i);
      expect(getTool(name).description, name).toMatch(/quota/i);
    }
  });

  it("keeps the old name as an alias of ui_launch_goal_run, saying so", async () => {
    // It launches ONE goal; a swarm run is now the goals launched together.
    expect(getTool("ui_launch_goal_run").description).toMatch(/one existing goal/);
    expect(getTool("ui_launch_swarm_run").description).toMatch(
      /^Old name for ui_launch_goal_run/,
    );
    expect(getTool("ui_launch_swarm_run").inputSchema).toEqual(
      getTool("ui_launch_goal_run").inputSchema,
    );
    for (const name of LAUNCH_TOOL_NAMES) {
      dispatchInspectorCommandMock.mockClear();
      await getTool(name).execute({ journey: "Book a flight" });
      expect(dispatchInspectorCommandMock, name).toHaveBeenCalledWith({
        type: "launchSwarmRun",
        payload: { journey: "Book a flight" },
      });
    }
  });

  it("ui_create_persona dispatches createPersona and requires name + role", async () => {
    await getTool("ui_create_persona").execute({
      name: "Impatient buyer",
      role: "customer",
      notes: "always in a hurry",
    });
    expect(dispatchInspectorCommandMock).toHaveBeenCalledWith({
      type: "createPersona",
      payload: {
        name: "Impatient buyer",
        role: "customer",
        notes: "always in a hurry",
      },
    });

    dispatchInspectorCommandMock.mockClear();
    const noRole = await getTool("ui_create_persona").execute({
      name: "Impatient buyer",
    });
    expect(noRole.isError).toBe(true);
    expect(dispatchInspectorCommandMock).not.toHaveBeenCalled();

    const noName = await getTool("ui_create_persona").execute({
      role: "customer",
    });
    expect(noName.isError).toBe(true);
    expect(dispatchInspectorCommandMock).not.toHaveBeenCalled();
  });

  it("ui_create_persona rejects non-string notes without dispatching", async () => {
    const result = await getTool("ui_create_persona").execute({
      name: "Ada",
      role: "engineer",
      notes: { not: "a string" },
    });
    expect(result.isError).toBe(true);
    expect(dispatchInspectorCommandMock).not.toHaveBeenCalled();
  });

  it("ui_open_journey_form dispatches openJourneyForm with optional persona + goal", async () => {
    await getTool("ui_open_journey_form").execute({});
    expect(dispatchInspectorCommandMock).toHaveBeenCalledWith({
      type: "openJourneyForm",
      payload: {},
    });

    await getTool("ui_open_journey_form").execute({
      persona: "Impatient buyer",
      goal: "Book a flight to Tokyo",
    });
    expect(dispatchInspectorCommandMock).toHaveBeenLastCalledWith({
      type: "openJourneyForm",
      payload: { persona: "Impatient buyer", goal: "Book a flight to Tokyo" },
    });
  });

  it("ui_open_journey_form rejects a non-string goal without dispatching", async () => {
    const result = await getTool("ui_open_journey_form").execute({ goal: 42 });
    expect(result.isError).toBe(true);
    expect(dispatchInspectorCommandMock).not.toHaveBeenCalled();
  });

  it("ui_open_journey_form rejects a non-string persona without dispatching", async () => {
    const result = await getTool("ui_open_journey_form").execute({
      persona: { not: "a string" },
    });
    expect(result.isError).toBe(true);
    expect(dispatchInspectorCommandMock).not.toHaveBeenCalled();
  });

  it("ui_launch_goal_run dispatches launchSwarmRun and requires 'journey'", async () => {
    await getTool("ui_launch_goal_run").execute({ journey: "Book a flight" });
    expect(dispatchInspectorCommandMock).toHaveBeenCalledWith({
      type: "launchSwarmRun",
      payload: { journey: "Book a flight" },
    });

    dispatchInspectorCommandMock.mockClear();
    const missing = await getTool("ui_launch_goal_run").execute({
      journey: "   ",
    });
    expect(missing.isError).toBe(true);
    expect(dispatchInspectorCommandMock).not.toHaveBeenCalled();
  });

  it("ui_launch_goal_run surfaces a billing/quota command error as a tool error", async () => {
    dispatchInspectorCommandMock.mockResolvedValue({
      id: "cmd-1",
      status: "error",
      error: {
        code: "execution_failed",
        message:
          "Cannot launch this goal run: Swarm run limit reached. Launching spends the organization's swarm quota, which is exhausted — do not retry until it resets or billing is updated.",
      },
    } satisfies InspectorCommandResponse);
    const result = await getTool("ui_launch_goal_run").execute({
      journey: "Book a flight",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("execution_failed");
    expect(result.content[0].text).toContain("swarm quota");
  });

  it("surfaces unknown-entity command errors (invalid_request) as tool errors", async () => {
    dispatchInspectorCommandMock.mockResolvedValue({
      id: "cmd-1",
      status: "error",
      error: {
        code: "invalid_request",
        message: 'No goal matches "Nope".',
      },
    } satisfies InspectorCommandResponse);
    const result = await getTool("ui_launch_goal_run").execute({
      journey: "Nope",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("invalid_request");
  });
});
