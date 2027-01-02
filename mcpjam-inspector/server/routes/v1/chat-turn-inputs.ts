import type { Context, Hono } from "hono";
import { makeFunctionReference } from "convex/server";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { describeMcpCall, resumeInputRequiredOperation } from "@mcpjam/sdk";
import { z } from "zod";
import { WEB_CALL_TIMEOUT_MS } from "../../config.js";
import { selectLocalMrtrSchema, validateLocalMrtrAnswer } from "../mcp/local-mrtr-forms.js";
import { createManualHostedConnection, projectServerSchema } from "../web/auth.js";
import { parseWithSchema } from "../web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import type {
  HarnessApiInputContext,
  HarnessApiInputResume,
} from "../../utils/harness/api-turn-mrtr-suspension.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import {
  computeMrtrBindingFingerprint, deriveServerConfigDigest, resolveMrtrAuthPrincipal,
  resolveMrtrNegotiatedEra, resumeMrtrContinuationLeg, settleMrtrTeardown,
} from "../../utils/mrtr-hosted-collector.js";
import { chatSessionClient } from "./chat-sessions.js";
import { v1Error, v1Resource } from "./envelope.js";
import { readJsonObjectBody } from "./adapter.js";

type ApiInputView = { turnId: string; status: string } & Partial<{
  sessionId: string;
  hostId: string;
  hostConfigId: string;
  continuationId: string;
  round: number;
  expiresAt: number;
  toolCallId: string;
  toolName: string;
  responseSubmitted: boolean;
  forms: Array<{
    key: string;
    message: string;
    requestedSchema: unknown;
  }>;
}>;

export type ApiInputResume = {
  turnId: string;
  sessionId: string;
  executionOwnerToken: string;
  supportsSequentialForms?: true;
  hostConfigId: string;
  resumeRequestJson: string;
  toolCallId: string;
  toolName: string;
  serverId: string;
  inputJson: string;
  resultJson: string;
};

export function apiTurnFormOptions(
  harnessApiInput: HarnessApiInputContext | undefined,
  saved: ApiInputResume | undefined,
) {
  const harnessApiInputResume: HarnessApiInputResume | undefined = saved && {
    turnId: saved.turnId,
    executionOwnerToken: saved.executionOwnerToken,
    serverId: saved.serverId,
    toolCallId: saved.toolCallId,
    toolName: saved.toolName,
    input: JSON.parse(saved.inputJson),
    result: JSON.parse(saved.resultJson),
  };
  return {
    ...(harnessApiInput ? { harnessApiInput } : {}),
    ...(harnessApiInputResume ? { harnessApiInputResume } : {}),
  };
}

const getInput = makeFunctionReference<
  "query",
  { turnId: string; responseRound?: number },
  ApiInputView | null
>("apiTurnInputs:get");
const responseSchema = z.strictObject({
  round: z.number().int().nonnegative(),
  responseKey: z.string().trim().min(1).max(200),
  responses: z.record(z.string(), z.record(z.string(), z.unknown())),
});
type ResponseReceipt = {
  turnId: string;
  round: number;
  status: "completed";
  continuationId: string;
  toolCallId: string;
};
const respond = makeFunctionReference<
  "mutation",
  z.infer<typeof responseSchema> & { turnId: string },
  | { outcome: "accepted" | "duplicate"; supportsSequentialForms?: true }
  | { outcome: "conflict" | "invalid" | "not_found" | "expired" | "indeterminate" }
  | { outcome: "replayed"; receipt: ResponseReceipt }
>("apiTurnInputs:respond");
type ResumeTarget = {
  projectId: string;
  serverId: string;
  continuationId: string;
  negotiatedEra: string;
  operationRound?: number;
};
type Round = { turnId: string; round: number };
const resumeTarget = makeFunctionReference<"query", Round, ResumeTarget | null>(
  "apiTurnInputs:resumeTarget",
);
const claimResult = makeFunctionReference<"mutation", Round, ApiInputResume | null>(
  "apiTurnInputs:claimResult",
);
const abandonResult = makeFunctionReference<
  "mutation", { turnId: string; executionOwnerToken: string }, null
>("apiTurnInputs:abandonResult");

export async function readApiTurnInput(c: Context, turnId: string) {
  return (await chatSessionClient(c)).query(getInput, { turnId });
}

async function driveFormRound(c: Context, target: ResumeTarget, input: z.infer<typeof responseSchema>) {
  const bearer = await getConvexBearerForRequest(c);
  const { manager } = await createManualHostedConnection(
    c, { projectId: target.projectId, serverId: target.serverId }, projectServerSchema,
    {
      timeoutMs: WEB_CALL_TIMEOUT_MS,
      mrtrInputCollectorForServer: () => async () => {
        throw new Error("The retry leg must return the next form to this turn.");
      },
      mrtrInputOptionsForServer: () => ({
        extensionClaims: ["openai/elicitation"],
        selectFormSchema: selectLocalMrtrSchema,
      }),
      advertiseSkillsExtension: true,
    },
  );
  try {
    const client = await manager.ensureManagedClient(target.serverId, {
      signal: c.req.raw.signal,
    });
    if (!client || resolveMrtrNegotiatedEra(manager, target.serverId) !== target.negotiatedEra)
      return v1Error(c, "CONFLICT", "The server can no longer resume this form.");
    const outcome = await resumeMrtrContinuationLeg({
      bearer,
      apiForm: true,
      submission: {
        continuationId: target.continuationId,
        round: target.operationRound ?? input.round,
        responses: Object.fromEntries(Object.entries(input.responses).map(([key, content]) => [
          key, { action: "accept" as const, content },
        ])),
      },
      bindingFingerprint: computeMrtrBindingFingerprint({
        serverId: target.serverId,
        negotiatedEra: target.negotiatedEra,
        serverConfigDigest: deriveServerConfigDigest(manager, target.serverId),
        authPrincipal: resolveMrtrAuthPrincipal(c),
      }),
      selectFormSchema: selectLocalMrtrSchema,
      driveLeg: async (state, responses) => {
        const { name, arguments: toolArguments } = state.originalParams;
        if (state.method !== "tools/call" || typeof name !== "string") {
          throw new Error("The saved form is missing its original tool.");
        }
        const serverId = target.serverId;
        const requestOptions = { timeout: WEB_CALL_TIMEOUT_MS, signal: c.req.raw.signal };
        const headers = await manager.mrtrToolParamHeaders(
          serverId, name, toolArguments, requestOptions,
        );
        const resumeWith = (headers: Record<string, string>) =>
          resumeInputRequiredOperation<CallToolResult>(client, state, responses, {
            requestOptions: { ...requestOptions, headers },
            signal: requestOptions.signal,
            selectFormSchema: selectLocalMrtrSchema,
            validateContent: validateLocalMrtrAnswer,
          });
        let leg;
        try {
          leg = await resumeWith(headers);
        } catch (error) {
          const refreshed = await manager.mrtrToolParamHeadersAfterMismatch(
            serverId, name, toolArguments, { error, headers }, requestOptions,
          );
          if (refreshed === undefined) throw error;
          leg = await resumeWith(refreshed);
        }
        if (leg.status === "input_required") return leg;
        try {
          await manager.assertMrtrToolOutputSchema(serverId, name, leg.result);
          return leg;
        } catch (error) {
          if (describeMcpCall({ error }).errorType !== "output_schema_error") throw error;
          // The server completed this call. Deliver a tool error on the same
          // call instead of saving the invalid payload or retrying a write.
          return {
            status: "complete",
            result: {
              isError: true,
              content: [{ type: "text", text: "The tool result did not match its output schema." }],
            },
          };
        }
      },
    });
    if (outcome.outcome === "failed" && !outcome.terminal && outcome.status !== 409)
      return v1Error(c, "CONFLICT", "The saved form could not resume. Read the turn's inputs before retrying.");
  } finally {
    await settleMrtrTeardown(() => manager.disconnectAllServers(), "[api-turn-inputs]");
  }
}

export function registerApiTurnInputs(
  router: Hono,
  resumeTurn: (c: Context, resume: ApiInputResume) => Promise<Response>,
): void {
  router.get("/chat-sessions/turns/:turnId/inputs", async (c) => {
    const state = await readApiTurnInput(c, c.req.param("turnId"));
    return state
      ? v1Resource(c, state, state.status === "pending" ? 202 : 200)
      : v1Error(c, "NOT_FOUND", "No form input is available for this turn.");
  });

  router.post("/chat-sessions/turns/:turnId/inputs", async (c) => {
    const turnId = c.req.param("turnId");
    const input = parseWithSchema(responseSchema, await readJsonObjectBody(c));
    const client = await chatSessionClient(c);
    const result = await client.mutation(respond, { ...input, turnId });
    if (result.outcome === "replayed") return v1Resource(c, result.receipt);
    if (result.outcome === "not_found")
      return v1Error(c, "NOT_FOUND", "No form input is available for this turn.");
    if (result.outcome === "invalid")
      return v1Error(
        c,
        "CONFLICT",
        "The answer does not match the saved form schema. Read the turn's inputs and try again.",
        { reason: "FORM_RESPONSE_INVALID" },
      );
    if (result.outcome === "conflict")
      return v1Error(
        c,
        "CONFLICT",
        "The form response is stale or conflicts with an earlier submission. Read the turn's inputs before retrying.",
      );
    const round = { turnId, round: input.round };
    if (result.outcome === "accepted" || result.outcome === "duplicate") {
      const target = await client.query(resumeTarget, round);
      if (target) {
        const failure = await driveFormRound(c, target, input);
        if (failure) return failure;
      }
      const resume = await client.mutation(claimResult, round);
      if (resume) {
        try {
          return await resumeTurn(c, resume);
        } finally {
          try {
            await client.mutation(abandonResult, {
              turnId,
              executionOwnerToken: resume.executionOwnerToken,
            });
          } catch (error) {
            reportRouteFailure("Could not settle the form delivery lease", error, {
              hop: "mcpjam_internal",
              source: "v1/chat-turn-inputs",
            });
          }
        }
      }
    }
    // A concurrent submit can finish this operation and park a new one
    // between respond and claimResult. Read the submitted operation's receipt.
    const readReceipt = (result.outcome === "accepted" || result.outcome === "duplicate") &&
      result.supportsSequentialForms;
    const state = await client.query(getInput, {
      turnId,
      ...(readReceipt ? { responseRound: input.round } : {}),
    });
    if (!state)
      return v1Error(c, "NOT_FOUND", "No form input is available for this turn.");
    return v1Resource(c, state, state.status === "pending" ? 202 : 200);
  });
}
