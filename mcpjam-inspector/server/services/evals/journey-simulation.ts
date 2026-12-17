type Message = { role: "user" | "assistant"; content: string };

type SimulationSnapshot = {
  revisionId: string;
  revision: number;
  prefix: readonly string[];
  system: string;
  personaModel: string;
  temperature?: number;
  maxOutputTokens: number;
  maxTurns: number;
  turnMicros: number;
  totalMicros: number;
};

type Launch = {
  runId: string;
  planHash: string;
  inputHash: string;
  pins: readonly { testCaseId: string; evalScenarioRevisionId: string }[];
  pinIndex: number;
  iterationId: string;
};

type Turn = Launch & {
  revisionId: string;
  turn: number;
  turnMicros: number;
};

type Options = {
  snapshot: SimulationSnapshot;
  launch: Launch;
  transcript: readonly Message[];
  signal: AbortSignal;
  // Atomically claim ONE turn inside the existing run hold. Never debit again.
  authorizeTurn: (
    turn: Turn,
    signal: AbortSignal,
  ) => Promise<"claimed" | "replay" | "denied">;
  generate: (args: {
    turn: Turn;
    model: string;
    system: string;
    messages: Message[];
    temperature?: number;
    maxOutputTokens: number;
    maxRetries: 0;
    signal: AbortSignal;
  }) => Promise<{ message: string; endSession: boolean }>;
  // Use the existing host session and recorder. Resolve after both messages persist.
  sendTurn: (
    turn: Turn,
    message: string,
    signal: AbortSignal,
  ) => Promise<string>;
};

export function checkLaunch(launch: Launch, revisionId: string) {
  if (
    !launch.runId.trim() ||
    !launch.inputHash.trim() ||
    !launch.planHash.trim() ||
    !launch.iterationId.trim() ||
    !revisionId.trim() ||
    !launch.pins.every(
      (pin) => pin.testCaseId.trim() && pin.evalScenarioRevisionId.trim(),
    ) ||
    launch.pins[launch.pinIndex]?.evalScenarioRevisionId !== revisionId
  )
    throw new Error("Review the selected Journey revision and launch.");
}

export function checkSnapshot(
  snapshot: SimulationSnapshot,
  launch: Launch,
  transcript?: readonly Message[],
) {
  const {
    revisionId,
    revision,
    maxTurns,
    maxOutputTokens,
    turnMicros,
    totalMicros,
    prefix,
  } = snapshot;
  checkLaunch(launch, revisionId);
  if (
    (snapshot.temperature !== undefined &&
      !Number.isFinite(snapshot.temperature)) ||
    !snapshot.system.trim() ||
    !snapshot.personaModel.trim() ||
    ![revision, maxTurns, maxOutputTokens, turnMicros, totalMicros].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    ) ||
    maxTurns > 20 ||
    maxTurns * turnMicros !== totalMicros
  )
    throw new Error(
      "Review the Journey revision and simulation allowance before running.",
    );
  if (!transcript) return;
  if (
    transcript.length !== prefix.length * 2 ||
    prefix.some((prompt, index) => {
      const user = transcript[index * 2];
      const reply = transcript[index * 2 + 1];
      return (
        user.role !== "user" ||
        user.content !== prompt ||
        reply.role !== "assistant"
      );
    })
  )
    throw new Error(
      "The transcript does not match the pinned Journey prompts.",
    );
}

// Called only after the scripted executor finishes the pinned prefix. This
// helper cannot start a run, replay a prefix, or obtain a second allowance.
export async function runJourneySimulation(options: Options) {
  const { signal, authorizeTurn, generate, sendTurn } = options;
  signal.throwIfAborted();
  const { snapshot, launch, transcript } = structuredClone({
    snapshot: options.snapshot,
    launch: options.launch,
    transcript: [...options.transcript],
  });
  checkSnapshot(snapshot, launch, transcript);
  for (let index = 0; index < snapshot.maxTurns; index++) {
    signal.throwIfAborted();
    const turn = {
      ...launch,
      revisionId: snapshot.revisionId,
      turn: index + 1,
      turnMicros: snapshot.turnMicros,
    };
    const claim = await authorizeTurn(turn, signal);
    signal.throwIfAborted();
    if (claim === "replay") return { reason: "replay", transcript } as const;
    if (claim !== "claimed")
      throw new Error("The Journey allowance did not authorize this turn.");

    // The simulated user sees the host's replies as incoming messages.
    const messages = transcript.map<Message>(({ role, content }) => ({
      role: role === "user" ? "assistant" : "user",
      content,
    }));
    if (!messages.length)
      messages.push({ role: "user", content: "Send your first message." });
    const { message, endSession } = await generate({
      turn,
      messages,
      system: snapshot.system,
      model: snapshot.personaModel,
      ...(snapshot.temperature !== undefined
        ? { temperature: snapshot.temperature }
        : {}),
      maxOutputTokens: snapshot.maxOutputTokens,
      maxRetries: 0,
      signal,
    });
    signal.throwIfAborted();
    if (message.trim()) {
      const reply = await sendTurn(turn, message, signal);
      transcript.push(
        { role: "user", content: message },
        { role: "assistant", content: reply },
      );
      signal.throwIfAborted();
    } else if (!endSession || !transcript.length) {
      throw new Error("The simulated user did not provide a message.");
    }
    if (endSession) return { reason: "finished", transcript } as const;
  }
  return { reason: "limit", transcript } as const;
}
