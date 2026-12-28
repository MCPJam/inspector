/**
 * The hosted run routes' request schemas. Each passes unknown fields through,
 * so the project and guest fields reach the lookup that resolves the server.
 */
import { taskStepSchema } from "../shared/conformance-task-step.js";
import { z } from "zod";
import {
  MCP_PROTOCOL_VERSIONS,
  MCP_READINESS_IDS,
  MCP_TASKS_READINESS_IDS,
} from "@mcpjam/sdk";
import { appsRunFields } from "../shared/conformance-apps-tool-call";
import { conformanceCheckFields } from "../shared/conformance-check-fields";
import { conformanceDeadlineFields } from "../shared/conformance-deadline.js";
import {
  conformanceInputResponsesSchema,
  conformanceProbeFields,
} from "../shared/conformance-probes";

export const protocolSchema = z
  .object({
    ...conformanceDeadlineFields,
    /** Pin the run to one protocol version; absent ⇒ adopt the negotiated one. */
    protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
    /** Run only these checks, as picked before Run; absent ⇒ all of them. */
    checkIds: conformanceCheckFields.protocolCheckIds,
    /** Run only this advice; absent ⇒ all of it, empty ⇒ none. */
    readinessIds: z.array(z.enum(MCP_READINESS_IDS)).optional(),
    /** Tools named as safe for the checks that must call one. */
    ...conformanceProbeFields,
  })
  .passthrough(); // project/guest fields pass through to resolveHostedHttpConfig

export const appsSchema = z
  .object({
    ...conformanceDeadlineFields,
    protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
    ...appsRunFields,
  })
  .passthrough(); // project/guest fields pass through to resolveHostedServerConfig

export const tasksSchema = z
  .object({
    ...conformanceDeadlineFields,
    protocolVersion: z.enum(MCP_PROTOCOL_VERSIONS).optional(),
    /** Tool used to provoke a task; required on the extension wire, where
     *  tools carry no task metadata to pick from. */
    toolName: z.string().min(1).optional(),
    toolArguments: z.record(z.string(), z.unknown()).optional(),
    inputResponses: conformanceInputResponsesSchema,
    checkOverrides: conformanceCheckFields.tasksCheckOverrides,
    taskClaim: z.object({runId:z.string(),version:z.number().int().positive()}).optional(),
    taskStep: taskStepSchema,
  pollTimeoutMs: z.number().int().positive().max(120_000).optional(),
    /** Run only these checks, as picked before Run; absent ⇒ all of them. */
    checkIds: conformanceCheckFields.tasksCheckIds,
    /** Report only this advice; absent ⇒ all of it, empty ⇒ none. */
    readinessIds: z.array(z.enum(MCP_TASKS_READINESS_IDS)).optional(),
  })
  .passthrough(); // project/guest fields pass through to resolveHostedServerConfig
