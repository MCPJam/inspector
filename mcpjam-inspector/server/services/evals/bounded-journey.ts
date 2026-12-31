import { extractFinalAssistantMessage } from "@/shared/eval-matching";
import { engineApprovalMode } from "@/shared/tool-approval";
import { hostedModelDefinitionsFromSnapshot } from "@/shared/types";
import { runUnifiedAssistantTurn } from "../../utils/turn-execution.js";
import { HOSTED_STEP_MAX_OUTPUT_TOKENS } from "../hosted-step-limits.js";
import {
  driveHostedEvalTurn,
  type DriveHostedEvalTurnParams,
  type HostedEvalTurnOutcome,
} from "./drive-hosted-eval-turn.js";
import {
  journeyFields,
  type JourneyCaps,
  type JourneySlot,
} from "./journey-dispatch.js";
import {
  runJourneySimulation,
  checkLaunch,
  checkSnapshot,
} from "./journey-simulation.js";
import { addUsageTotals } from "./types.js";

type Simulation = Parameters<typeof runJourneySimulation>[0];
type Launch = Simulation["launch"] & { requestKey: string; cellIndex: number };
type Assistant = {
  prompt: string;
  promptIndex: number;
  caps: JourneyCaps;
  slot: JourneySlot;
  signal: AbortSignal;
};
type Persona = Parameters<Simulation["generate"]>[0] & { slot: JourneySlot };
type Options = {
  launch: Launch;
  prompts: readonly string[];
  snapshot?: Simulation["snapshot"];
  caps: JourneyCaps;
  signal: AbortSignal;
  // Non-charging preflight. Only /stream claims a model request.
  authorizeTurn: (
    turn: Launch & Pick<JourneySlot, "phase" | "turn"> & { revisionId: string },
    signal: AbortSignal,
  ) => ReturnType<Simulation["authorizeTurn"]>;
  invokeAssistant: (input: Assistant) => Promise<string>;
  generate?: (input: Persona) => ReturnType<Simulation["generate"]>;
};

export async function runBoundedJourney(options: Options) {
  const { signal, authorizeTurn, invokeAssistant, generate } = options;
  signal.throwIfAborted();
  const { launch, prompts, snapshot, caps } = structuredClone({
    launch: options.launch,
    prompts: options.prompts,
    snapshot: options.snapshot,
    caps: options.caps,
  });
  const revisionId = launch.pins[launch.pinIndex]?.evalScenarioRevisionId;
  if (
    !revisionId ||
    !launch.requestKey.trim() ||
    !Number.isSafeInteger(launch.cellIndex) ||
    launch.cellIndex < 0 ||
    ![caps.maxOutputTokens, caps.maxSteps].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) ||
    caps.maxOutputTokens > HOSTED_STEP_MAX_OUTPUT_TOKENS ||
    prompts.some((prompt) => !prompt.trim()) ||
    (!snapshot && !prompts.length) ||
    (snapshot &&
      (!generate || snapshot.maxOutputTokens > HOSTED_STEP_MAX_OUTPUT_TOKENS))
  )
    throw new Error("Review the Journey prompts, launch and model limits.");
  checkLaunch(launch, revisionId);
  if (snapshot) {
    checkSnapshot(snapshot, launch);
    if (
      snapshot.prefix.length !== prompts.length ||
      snapshot.prefix.some((p, i) => p !== prompts[i])
    )
      throw new Error("The prompts do not match the reviewed Journey.");
  }
  const transcript: Array<Simulation["transcript"][number]> = [];
  const gate = (phase: JourneySlot["phase"], turn: number) =>
    authorizeTurn(
      structuredClone({ ...launch, revisionId, phase, turn }),
      signal,
    );
  for (const [turn, prompt] of prompts.entries()) {
    signal.throwIfAborted();
    const decision = await gate("fixed", turn);
    signal.throwIfAborted();
    if (decision === "replay") return { reason: "replay", transcript } as const;
    if (decision !== "claimed")
      throw new Error("The Journey turn was not authorized.");
    const reply = await invokeAssistant({
      prompt,
      promptIndex: turn,
      caps,
      signal,
      slot: { ...launch, phase: "fixed", turn, step: 0 },
    });
    signal.throwIfAborted();
    transcript.push(
      { role: "user", content: prompt },
      { role: "assistant", content: reply },
    );
  }
  if (!snapshot || !generate)
    return { reason: "finished", transcript } as const;
  return runJourneySimulation({
    launch,
    snapshot,
    signal,
    transcript,
    authorizeTurn: ({ turn }) => gate("simulation", turn - 1),
    generate: (input) =>
      generate({
        ...input,
        slot: {
          ...launch,
          phase: "simulation",
          turn: input.turn.turn - 1,
          step: 0,
        },
      }),
    sendTurn: ({ turn }, prompt) =>
      invokeAssistant({
        prompt,
        promptIndex: prompts.length + turn - 1,
        caps,
        signal,
        slot: { ...launch, phase: "simulation", turn: turn - 1, step: 1 },
      }),
  });
}

type Context = Omit<
  DriveHostedEvalTurnParams,
  "prompt" | "promptIndex" | "widgetChecks"
>;
export class JourneyTurnFailure extends Error {
  constructor(readonly outcome: Extract<HostedEvalTurnOutcome, { kind: "failed" }>) {
    super(outcome.iterationError);
  }
}

export function hostedJourneyDriver(
  ctx: Context & { reviewedProjectId?: string },
  snapshot?: Simulation["snapshot"],
  recheck?: () => Promise<void>,
  skills?: import("./benchmark-driver.js").BenchmarkIteration["skills"],
) {
  if (
    ctx.harness ||
    ctx.agentLoop ||
    ctx.webTurnSteps ||
    ctx.endpointPath !== "/stream"
  )
    throw new Error("Choose an emulated hosted environment for this Journey.");
  const model =
    snapshot &&
    hostedModelDefinitionsFromSnapshot().find(
      (m) => m.id === snapshot.personaModel,
    );
  if (snapshot && !model)
    throw new Error("Choose a hosted model for the simulated user.");
  // The persona shares the reviewed project, not the assistant's model or tools.
  const project = ctx.reviewedProjectId ? { projectId: ctx.reviewedProjectId } : {};
  return {
    async invokeAssistant({
      prompt,
      promptIndex,
      caps,
      signal,
      slot,
    }: Assistant) {
      const offset = ctx.acc.messageHistory.length;
      const prepared = skills && promptIndex > 0
        ? await skills.prepare(promptIndex)
        : ctx.prepared;
      let authorized = false;
      const check = skills ? async () => {
        await skills.check(promptIndex);
        authorized = true;
      } : recheck;
      const outcome = await driveHostedEvalTurn({
        ...ctx,
        prepared,
        prompt,
        promptIndex,
        abortSignal: signal,
        maxSteps: caps.maxSteps,
        extraBodyFields: {
          ...ctx.extraBodyFields,
          ...project,
          ...journeyFields(slot, caps, check),
        },
      });
      if (outcome.kind === "cancelled")
        throw new DOMException("Journey cancelled", "AbortError");
      if (skills && authorized) await skills.record(prepared, promptIndex);
      if (outcome.kind === "failed") throw new JourneyTurnFailure(outcome);
      if (skills && !authorized) throw new Error("The Journey turn was not authorized.");
      return (
        extractFinalAssistantMessage(ctx.acc.messageHistory.slice(offset)) ?? ""
      );
    },
    async generate(input: Persona) {
      if (!model || model.id !== input.model)
        throw new Error("Review the simulated user model.");
      let failure: string | undefined;
      const result = await runUnifiedAssistantTurn({
        runtime: {
          kind: "hosted",
          endpointPath: "/stream",
          extraHeaders: ctx.extraHeaders,
          extraBodyFields: journeyFields(
            input.slot,
            {
              maxSteps: 1,
              maxOutputTokens: input.maxOutputTokens,
            },
            recheck,
          ),
        },
        modelDefinition: model,
        ...project,
        messages: input.messages,
        systemPrompt: input.system,
        temperature: input.temperature,
        tools: {},
        mcpClientManager: ctx.mcpClientManager,
        authContext: ctx.evalAuthContext,
        sourceType: "eval",
        origin: "eval",
        streamSink: "none",
        persistMode: "caller",
        approvalMode: engineApprovalMode("eval"),
        abortSignal: input.signal,
        maxSteps: 1,
        onEngineError: (event: { message: string }) => {
          failure = event.message;
        },
      });
      if (failure) throw new Error(failure);
      addUsageTotals(ctx.acc.accumulatedUsage, result.usage);
      const text = extractFinalAssistantMessage(result.newMessages) ?? "";
      const sentinel = "<END_SESSION>";
      return {
        message: text.replaceAll(sentinel, "").trim(),
        endSession: text.includes(sentinel),
      };
    },
  };
}
