import type { ModelMessage, ToolResultPart } from "ai";
import type { MCPClientManager } from "@mcpjam/sdk";
import { z } from "zod";
import { isModelFree } from "@/shared/steps";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { getManagerConnections } from "../../utils/mcp-connections.js";
import {
  hasServiceCredential,
  serviceCredentialHeaders,
} from "../service-credential.js";
import { requireConvexHttpUrl } from "./route-helpers.js";
import type { ExperimentLaunch, SuiteRunRecorder } from "./recorder.js";
import type {
  PreviewSkillEvidence,
  PreviewSkillTarget,
} from "./preview-skill-turn.js";
import type {
  StepExecutorHandlers,
  StepEngineOutcome,
} from "./step-executor.js";

export type { PreviewSkillTarget };

export const manualSkillsSchema = z.object({
  serverId: z.string().min(1),
  excludedUris: z.array(z.string().min(1).max(2048)).max(128),
}).strict();
export type ManualSkills = z.infer<typeof manualSkillsSchema>;

function unavailable(message: string) {
  return new WebRouteError(422, ErrorCode.FEATURE_NOT_SUPPORTED, message);
}

// Check every authorized account group before creating the run. The manager
// pins the mock version when it opens and on every authorization refresh.
export async function checkSkillConnection(
  manager: MCPClientManager,
  id: string,
  manual = false,
) {
  const accounts = getManagerConnections(manager)?.[id];
  const key = accounts?.[0]?.key ?? id;
  try {
    // The manager can return before the selected account finishes initialize.
    if (
      (accounts && (accounts.length !== 1 || accounts[0]?.serverId !== id)) ||
      !manager.hasServer(key) ||
      !(await manager.ensureSkillsSupport(key)).active
    ) {
      throw unavailable(
        manual
          ? "Choose one connected account with skills support for this suite."
          : "Choose one connected mock account with skills support for this round.",
      );
    }
  } catch (error) {
    if (!manual) await manager.disconnectAllServers();
    throw error;
  }
}

const builtIn = z
  .object({
    agentLoop: z.null().optional(),
    harness: z.null().optional(),
  })
  .nullish();

export function checkSkillRunner(host: unknown) {
  if (!builtIn.safeParse(host).success || !hasServiceCredential()) {
    throw unavailable(
      "Use MCPJam’s built-in runner on a deployment that records live skills.",
    );
  }
  requireConvexHttpUrl();
}

const snapshot = z.object({
  mode: z.literal("live").optional(),
  hostConfig: builtIn,
  skillsExcluded: z.literal(false).optional(),
  pinnedSkills: z
    .array(z.object({ serverSkillVersionId: z.never().optional() }))
    .optional(),
  evalServerSkills: z.array(z.never()).optional(),
  testCases: z
    .array(
      z.object({
        hostConfigOverride: builtIn,
        steps: z.unknown().optional(),
      }),
    )
    .nonempty(),
  configSnapshot: z.object({
    executionVenue: z.literal("hosted").optional(),
    environment: z.object({
      servers: z.array(z.string()),
      serverBindings: z.array(
        z.object({
          serverName: z.string().min(1),
          projectServerId: z.string().optional(),
        }),
      ),
    }),
  }),
});

// Read the name from the writer's frozen binding even when the request used
// different display names. Run this before iterations reserve usage.
export function liveSkillTarget(
  request: ExperimentLaunch | ManualSkills,
  response: unknown,
): PreviewSkillTarget {
  const parsed = snapshot.safeParse(response);
  if (
    ("mockServerId" in request && !request.liveSkillsEnabled) ||
    !parsed.success ||
    parsed.data.testCases.some(
      (row) =>
        isModelFree(row.steps) ||
        (Array.isArray(row.steps) &&
          row.steps.some((step) => step?.kind === "agent")),
    )
  ) {
    throw unavailable(
      "Use MCPJam’s built-in runner, prompt cases and a live environment without pinned server skills.",
    );
  }
  const { servers, serverBindings } = parsed.data.configSnapshot.environment;
  const serverId = "mockServerId" in request ? request.mockServerId : request.serverId;
  const bindings = serverBindings.filter(
    (row) => row.projectServerId === serverId,
  );
  const name = bindings[0]?.serverName;
  if (
    !name ||
    bindings.length !== 1 ||
    !servers.includes(name) ||
    serverBindings.filter((row) => row.serverName === name).length !== 1
  ) {
    throw unavailable("Select the skill server once with a unique name.");
  }
  return {
    enabled: true,
    serverId,
    serverName: name,
    turnIndex: 0,
    excludedUris: "excludedUris" in request ? request.excludedUris : request.removals
      .filter((item) => item.kind === "skill")
      .map((item) => item.name),
  };
}

const receipt = z.object({ status: z.enum(["stored", "duplicate"]) });

export async function writeSkillEvidence(scope: {
  runId: string;
  iterationId: string;
  executionAttemptId: string;
  serverId: string;
  accountRef?: string;
}, evidence: PreviewSkillEvidence) {
  const response = await fetch(
    new URL("/internal/v1/eval-server-skills/evidence", requireConvexHttpUrl()),
    {
      method: "POST",
      redirect: "error",
      headers: {
        ...serviceCredentialHeaders(),
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ ...scope, liveSkillsEnabled: true, evidence }),
    },
  );
  if (!response.ok || !receipt.safeParse(await response.json()).success) {
    throw unavailable(
      "Could not record live skill evidence. Check the round before retrying.",
    );
  }
}

// One preparation per iteration. Prompt and widget follow-ups share their
// trace ordinal. Split only the reads, retaining the same delivered catalog.
export function previewSkillCapture(
  recorder: SuiteRunRecorder | null | undefined,
  iterationId: string | undefined,
  snapshot: (() => PreviewSkillEvidence) | undefined,
) {
  if (!recorder?.previewSkillTarget) return;
  const {
    runId,
    previewSkillTarget: { serverId },
  } = recorder;
  if (!iterationId || !snapshot) {
    throw unavailable(
      "Live skill discovery requires a recorded iteration. Start a new round.",
    );
  }
  const executionAttemptId = recorder.executionAttemptIdFor?.(iterationId);
  if (!executionAttemptId)
    throw unavailable(
      "The runner could not confirm the iteration. Start a new round.",
    );
  const readEvidence = snapshot;
  const offsets = new Map<number, number>();
  const initial = recorder.previewSkillTarget.manual ? snapshot() : undefined;
  let setupFailure: string | undefined;
  if (initial && initial.discovery !== "complete") {
    const reason = initial.timedOut
      ? "timed out"
      : initial.discovery === "partial" ? "was incomplete" : "failed";
    setupFailure = `Ungraded: listing skills on ${initial.serverName} ${reason}. Check the connection and start a new run.`;
    offsets.set(initial.turnIndex, 0);
  }
  function track<T extends { turnOrdinal: number }>(
    execute: (args: T) => Promise<StepEngineOutcome>,
  ) {
    return async (args: T) => {
      const result = await execute(args);
      if (!result.cancelled && !result.setupFailure) {
        offsets.set(args.turnOrdinal, readEvidence().reads.length);
      }
      return result;
    };
  }
  return {
    setupFailure,
    observe(handlers: StepExecutorHandlers): StepExecutorHandlers {
      return {
        ...handlers,
        onPrompt: track(handlers.onPrompt),
        ...(handlers.onFollowUp
          ? { onFollowUp: track(handlers.onFollowUp) }
          : {}),
      };
    },
    async persist() {
      const { reads, serverName, skills, discovery, readsTruncated } = snapshot();
      let start = 0;
      for (const [turnIndex, end] of offsets) {
        const evidence = {
          serverName, skills, discovery, readsTruncated,
          turnIndex,
          reads: reads.slice(start, end),
        };
        await writeSkillEvidence({runId, iterationId, executionAttemptId, serverId}, evidence);
        start = end;
      }
    },
  };
}

// A tool result remains visible to the model while it is running. Keep file
// bodies out of both the saved tool messages and provider request replays.
export function previewTrace(
  input: Parameters<SuiteRunRecorder["finishIteration"]>[0],
) {
  const skillTools = new Set(["loadSkill", "readSkillFile", "listSkillFiles"]);
  const traceMessagePromptIndices =
    input.traceMessagePromptIndices && new Map<ModelMessage, number>();
  const redact = (part: ToolResultPart): ToolResultPart =>
    skillTools.has(part.toolName)
      ? {
          type: "tool-result",
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: { type: "text", value: "[Skill content omitted]" },
        }
      : part;
  const messages = input.messages.map((message): ModelMessage => {
    let safe = message;
    if (message.role === "tool") {
      safe = {
        ...message,
        content: message.content.map((part) =>
          part.type === "tool-result" ? redact(part) : part,
        ),
      };
    } else if (message.role === "assistant" && Array.isArray(message.content)) {
      safe = {
        ...message,
        content: message.content.map((part) =>
          part.type === "tool-result" ? redact(part) : part,
        ),
      };
    }
    const index = input.traceMessagePromptIndices?.get(message);
    if (index !== undefined) traceMessagePromptIndices?.set(safe, index);
    return safe;
  });
  return { messages, traceMessagePromptIndices, requestPayloads: undefined };
}
