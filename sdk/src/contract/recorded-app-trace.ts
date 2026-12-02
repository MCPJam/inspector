import { z } from "zod";
import {
  elementLocatorSchema,
  MAX_TEST_STEPS,
  type ElementLocator,
} from "./steps.js";

const maxRecordedActions = MAX_TEST_STEPS - 2;

export const recordedAppTraceSchema = z.object({
  apps: z.array(
    z.object({
      toolCallId: z.string(),
      toolName: z.string(),
      serverId: z.string().optional(),
    })
  ),
  actions: z.array(
    z.object({
      toolCallId: z.string(),
      stepIndex: z.number().int().nonnegative(),
      promptIndex: z.number().int().nonnegative(),
      elapsedMs: z.number().nonnegative(),
      ts: z.number(),
      action: z.string(),
      actor: z.enum(["persona", "model", "scripted", "person"]).optional(),
      // A person's step (a Playground chat) says which app, what it acted on
      // and what was typed; a secret typed reads `{{secret:?}}`.
      toolName: z.string().optional(),
      locator: elementLocatorSchema.optional(),
      text: z.string().optional(),
      ok: z.boolean().optional(),
      target: z
        .object({
          role: z.string(),
          name: z.string(),
          scope: z.literal("host").optional(),
        })
        .optional(),
      requiresModelFollowUp: z.boolean(),
    })
  ),
  summary: z.object({
    attempted: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    elapsedMs: z.number().nonnegative(),
  }),
  truncated: z.boolean(),
});
export type RecordedAppTrace = z.infer<typeof recordedAppTraceSchema>;

/** Keep replay metadata only. Raw screenshots, widget messages and tool
 * results remain in the original trace evidence.
 *
 * A goal run is recorded when its persona acted (`personaAppActions`); a
 * Playground chat when its person did. `summary` counts the persona's actions
 * only, so a Playground chat's is zero. */
export function projectRecordedAppTrace(evidence: {
  widgetRenderObservations?: readonly {
    toolCallId: string;
    toolName: string;
    serverId?: string;
    status: string;
  }[];
  browserInteractionSteps?: readonly {
    toolCallId: string;
    stepIndex: number;
    promptIndex: number;
    elapsedMs: number;
    ts: number;
    action: string;
    actor?: "persona" | "model" | "scripted" | "person";
    ok?: boolean;
    target?: { role: string; name: string; scope?: "host" };
    followUps?: readonly string[];
    toolName?: string;
    locator?: ElementLocator;
    text?: string;
  }[];
  personaAppActions?: RecordedAppTrace["summary"];
}): RecordedAppTrace | undefined {
  const actions = evidence.browserInteractionSteps ?? [];
  const byPerson = actions.some(({ actor }) => actor === "person");
  if (!evidence.personaAppActions && !byPerson) return undefined;
  const toolCallIds = new Set(actions.map(({ toolCallId }) => toolCallId));
  const apps = (evidence.widgetRenderObservations ?? [])
    .filter(
      (row) => row.status === "rendered" && toolCallIds.has(row.toolCallId)
    )
    .slice(0, maxRecordedActions)
    .map(({ toolCallId, toolName, serverId }) => ({
      toolCallId,
      toolName,
      serverId,
    }));
  return recordedAppTraceSchema.parse({
    apps,
    actions: actions.slice(0, maxRecordedActions).map((step) => ({
      toolCallId: step.toolCallId,
      stepIndex: step.stepIndex,
      promptIndex: step.promptIndex,
      elapsedMs: step.elapsedMs,
      ts: step.ts,
      action: step.action,
      actor: step.actor,
      ok: step.ok,
      target: step.target,
      ...(step.actor === "person" && personStep(step)),
      requiresModelFollowUp: Boolean(step.followUps?.length),
    })),
    summary: evidence.personaAppActions ?? {
      attempted: 0,
      succeeded: 0,
      elapsedMs: 0,
    },
    truncated: actions.length > maxRecordedActions,
  });
}

/** What a person's step adds. A locator the contract can't read is left out
 * rather than failing the whole recording. */
function personStep(step: {
  toolName?: string;
  locator?: unknown;
  text?: string;
}) {
  const locator = elementLocatorSchema.safeParse(step.locator);
  return {
    ...(step.toolName !== undefined && { toolName: step.toolName }),
    ...(locator.success && { locator: locator.data }),
    ...(step.text !== undefined && { text: step.text }),
  };
}
