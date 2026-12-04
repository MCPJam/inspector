/**
 * Swarms-screen tools: create a persona, open the new-journey form, and
 * launch one goal's run.
 *
 * Mount-scoped like the evals/registry groups: `SwarmsTab` owns the command
 * handlers and the personas/journeys they resolve against, so the tools exist
 * exactly while `/swarms` is mounted. Two deliberate postures:
 *
 * - **Prefill vs. commit.** A persona is low-entropy (a name + role + optional
 *   notes) so `ui_create_persona` commits directly and the new persona shows
 *   up in the sidebar. A journey targets HOSTS and sets fan-out/turn config,
 *   so `ui_open_journey_form` only opens the form for the human — the
 *   `ui_open_server_form` / `ui_open_eval_suite_form` precedent. The only
 *   prefill it may carry is the goal text.
 * - **Billing.** `ui_launch_goal_run` fans out N sessions and SPENDS the
 *   org's quota through the `launchJourneyRun` REST path (with a per-launch
 *   idempotency key), so the server's quota and billing checks apply. It is `destructiveHint:
 *   true` (confirmation pill) and `openWorldHint: true` (real model + MCP
 *   traffic). A 402/quota rejection comes back as an `execution_failed`
 *   command error naming the limit, never a bypass. It launches ONE goal;
 *   `ui_launch_swarm_run`, its name before a swarm run meant many goals, still
 *   runs it.
 *
 * Out of v1 (see the module comment in SwarmsTab.tsx): promote-to-eval (the
 * promotable session is lazily paginated inside a per-run view with no
 * top-level "selected session") and host CRUD (lives on Connect). The
 * snapshot still surfaces host targets by name.
 */

import type { UiToolDefinition } from "../ui-tools-registry";
import {
  commandResponseToActionResult,
  dispatchInspectorCommand,
} from "../ui-actions";
import {
  PUBLISH_NATIVE,
  asOptionalString,
  errorResult,
  fromActionResult,
} from "./shared";

const PERSONA_PROPERTY = {
  type: "string",
  description:
    "Persona as the Personas list shows it: its name (e.g. 'Impatient buyer') or its id.",
} as const;

const JOURNEY_PROPERTY = {
  type: "string",
  description:
    "Goal as its card shows it: the goal text (e.g. 'Book a flight to Tokyo') or the goal id. Must belong to the currently selected persona.",
} as const;

const LAUNCH_GOAL_RUN_DESCRIPTION =
  "Launch a run of one existing goal: its sessions per host run on each of its hosts, making REAL model and MCP tool calls that SPEND the organization's quota (the server's quota and billing checks apply: a refusal comes back as an error and nothing runs). The goal must belong to the currently selected persona. The run continues in the background; ui_snapshot_app shows its progress.";

/** Launch one goal's run, under its name or the name it had before. */
function launchGoalRunTool(
  name: string,
  description: string,
): UiToolDefinition {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: { journey: JOURNEY_PROPERTY },
      required: ["journey"],
      additionalProperties: false,
    },
    readOnly: false,
    // Spends money and drives real third-party MCP traffic → destructive +
    // open-world. A retry is a new launch intent (the launch key dedupes a
    // network retry, not a deliberate re-invocation), so NOT idempotent.
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    nativePublication: PUBLISH_NATIVE,
    execute: async (args) => {
      const journey = asOptionalString(args.journey);
      if (!journey) {
        return errorResult("Missing required 'journey' string.");
      }
      const response = await dispatchInspectorCommand({
        type: "launchSwarmRun",
        payload: { journey },
      });
      return fromActionResult(commandResponseToActionResult(response));
    },
  };
}

export function buildSwarmsUiTools(): UiToolDefinition[] {
  return [
    {
      name: "ui_create_persona",
      description:
        "Create a persona on the Swarms screen — a simulated user a goal runs as. Takes a short name and a role (e.g. 'QA tester', 'first-time customer'), plus optional free-text notes describing personality. Low-entropy, so this creates the persona directly and selects it. Goals and runs for the persona are added afterward.",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Short display name for the persona.",
          },
          role: {
            type: "string",
            description: "The persona's role (e.g. 'QA tester').",
          },
          notes: {
            type: "string",
            description: "Optional personality / behavior notes.",
          },
        },
        required: ["name", "role"],
        additionalProperties: false,
      },
      readOnly: false,
      // Creates a new persona each time (not idempotent), stays inside MCPJam.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      nativePublication: PUBLISH_NATIVE,
      execute: async (args) => {
        const name = asOptionalString(args.name);
        const role = asOptionalString(args.role);
        if (!name) {
          return errorResult("Missing required 'name' string.");
        }
        if (!role) {
          return errorResult("Missing required 'role' string.");
        }
        const notes = asOptionalString(args.notes);
        if (args.notes !== undefined && typeof args.notes !== "string") {
          return errorResult("'notes' must be a string when provided.");
        }
        const response = await dispatchInspectorCommand({
          type: "createPersona",
          payload: { name, role, ...(notes ? { notes } : {}) },
        });
        return fromActionResult(commandResponseToActionResult(response));
      },
    },
    {
      name: "ui_open_journey_form",
      description:
        "Open the new-goal form on the Swarms screen for the user to fill in and submit. A goal picks which HOSTS it runs against and how many sessions per host — high-entropy choices, so this only prepares the form; it never creates the goal. Optionally selects a persona and prefills the goal text. To START a goal that already exists, use ui_launch_goal_run instead.",
      inputSchema: {
        type: "object",
        properties: {
          persona: PERSONA_PROPERTY,
          goal: {
            type: "string",
            description:
              "Optional goal text to prefill (what the persona is trying to accomplish).",
          },
        },
        additionalProperties: false,
      },
      readOnly: false,
      // Prepares a form for the user; nothing is created and no run is spent.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      nativePublication: PUBLISH_NATIVE,
      execute: async (args) => {
        const persona = asOptionalString(args.persona);
        if (args.persona !== undefined && persona === undefined) {
          return errorResult(
            "'persona' must be a non-empty string when provided.",
          );
        }
        const goal = asOptionalString(args.goal);
        if (args.goal !== undefined && goal === undefined) {
          return errorResult("'goal' must be a non-empty string when provided.");
        }
        const response = await dispatchInspectorCommand({
          type: "openJourneyForm",
          payload: {
            ...(persona ? { persona } : {}),
            ...(goal ? { goal } : {}),
          },
        });
        return fromActionResult(commandResponseToActionResult(response));
      },
    },
    launchGoalRunTool("ui_launch_goal_run", LAUNCH_GOAL_RUN_DESCRIPTION),
    launchGoalRunTool(
      "ui_launch_swarm_run",
      `Old name for ui_launch_goal_run, kept for agents that still call it. ${LAUNCH_GOAL_RUN_DESCRIPTION}`,
    ),
  ];
}
