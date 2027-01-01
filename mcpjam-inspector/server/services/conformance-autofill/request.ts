import { EVENTS_CHECK_IDS, EVENTS_RULE_CHECK_IDS } from "@mcpjam/sdk";
import {
  MAX_REPLAY_LIMIT,
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_OAUTH_READINESS_IDS,
  MCP_PROTOCOL_VERSIONS,
  MCP_READINESS_IDS,
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_READINESS_IDS,
  MCP_TASKS_TOOL_CHECK_IDS,
  OAUTH_CHECK_SOURCES,
} from "@mcpjam/sdk/browser";
import { z } from "zod";
import { isPromptOverrideCheck } from "../../../shared/conformance-prompt-overrides.js";
import type {
  ConformanceProbes,
  ConformanceSelection,
} from "../../../shared/conformance-settings.js";
import {
  conformanceInputResponsesSchema,
  conformanceProbeFields,
  oauthInsufficientScopeProbeSchema,
} from "../../routes/shared/conformance-probes.js";

const id = z.string().trim().min(1).max(256);
const eventId = z.enum([...EVENTS_CHECK_IDS, ...EVENTS_RULE_CHECK_IDS]);
const probe = conformanceProbeFields.toolCallProbe.unwrap();
const taskProbe = probe.extend({
  inputResponses: conformanceInputResponsesSchema,
});

// Drafts contain the user's choice of trigger, never a URL, headers or secrets.
const trigger = z.strictObject({
  kind: z.enum(["wait", "tool", "url"]),
  toolName: z.string().max(256).optional(),
  toolArguments: probe.shape.arguments,
  delayMs: z.number().int().min(0).max(300_000).optional(),
});
const event = z.strictObject({
  enabled: z.boolean(),
  eventName: z.string().optional(),
  arguments: probe.shape.arguments,
  trigger: trigger.optional(),
  replayLimit: z.number().int().positive().max(MAX_REPLAY_LIMIT).optional(),
});
const eventsInput = z.strictObject({
  profile: z.enum(["draft", "beta", "chatgpt"]).optional(),
  checkInputs: z
    .record(
      z.string().refine((key) => eventId.safeParse(key).success),
      event,
    )
    .optional(),
  modes: z.partialRecord(z.enum(["webhook", "poll", "push"]), event).optional(),
  trigger: trigger.optional(),
});

// Reuse run validation, adapting Inspector's names and representations. A
// scope-only draft is valid while the user has not yet picked a tool.
const { logLevelFilteringProbe, ...protocol } = conformanceProbeFields;
const probes: z.ZodType<ConformanceProbes> = z.strictObject({
  ...protocol,
  logLevelOverride: logLevelFilteringProbe,
  promptOverrides: protocol.promptOverrides
    .unwrap()
    .refine(
      (values) => Object.keys(values).every(isPromptOverrideCheck),
      "Unknown prompt check",
    )
    .optional(),
  tasksProbe: taskProbe.optional(),
  tasksOverrides: z
    .partialRecord(z.enum(MCP_TASKS_TOOL_CHECK_IDS), taskProbe)
    .optional(),
  uiToolResultProbe: probe.optional(),
  insufficientScopeProbe: oauthInsufficientScopeProbeSchema
    .extend({
      toolName: z.string().trim().max(256),
    })
    .optional(),
  eventsInput: eventsInput.optional(),
});
const selection: z.ZodType<ConformanceSelection> = z.strictObject({
  protocol: z.array(z.enum(MCP_CHECK_IDS)).optional(),
  protocolAdvice: z.array(z.enum(MCP_READINESS_IDS)).optional(),
  apps: z.array(z.enum(MCP_APPS_CHECK_IDS)).optional(),
  tasks: z.array(z.enum(MCP_TASKS_CHECK_IDS)).optional(),
  tasksAdvice: z.array(z.enum(MCP_TASKS_READINESS_IDS)).optional(),
  oauth: z.boolean().optional(),
  oauthUnscored: z.array(z.enum(Object.keys(OAUTH_CHECK_SOURCES))).optional(),
  oauthAdvice: z.array(z.enum(MCP_OAUTH_READINESS_IDS)).optional(),
});

export const inspectorRequest = z.object({
  projectId: id,
  serverId: id.optional(),
  serverName: id,
  connectionId: id.optional(),
  suites: z
    .array(z.enum(["protocol", "apps", "tasks", "oauth", "events"]))
    .min(1)
    .optional(),
  eventCheckIds: z.array(eventId).max(200).optional(),
  version: z.enum(["auto", ...MCP_PROTOCOL_VERSIONS]).default("auto"),
  probes: probes.default({}),
  selection: selection.default({}),
  previousPlanId: id.optional(),
});
export const reviewRequest = z.object({ planId: id });
export const decisionRequest = reviewRequest.extend({ approve: z.boolean() });
export const correctionRequest = reviewRequest.extend({ probes });
export type PrepareRequest = z.infer<typeof inspectorRequest>;
