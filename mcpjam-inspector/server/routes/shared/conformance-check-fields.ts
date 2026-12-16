/**
 * The fields of a run request that name checks. The local and hosted run
 * routes both use them, so both take the same ids, the checks the suite has in
 * the SDK. An id the suite does not have, such as a stale or misspelled pick,
 * is a 400 before anything runs.
 */
import {
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_TASKS_CHECK_IDS,
} from "@mcpjam/sdk";
import { z } from "zod";
import { conformanceTaskOverridesSchema } from "./conformance-probes.js";

export const conformanceCheckFields = {
  protocolCheckIds: z.array(z.enum(MCP_CHECK_IDS)).min(1).optional(),
  appsCheckIds: z.array(z.enum(MCP_APPS_CHECK_IDS)).min(1).optional(),
  tasksCheckIds: z.array(z.enum(MCP_TASKS_CHECK_IDS)).min(1).optional(),
  /** Each Tasks check's own tool, for any Tasks check that calls one. */
  tasksCheckOverrides: conformanceTaskOverridesSchema,
};
