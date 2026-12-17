type Identity = {
  runId: string;
  iterationId: string;
  planHash: string;
  inputHash: string;
  cellIndex: number;
  requestKey: string;
};

export type JourneySlot = Identity & {
  phase: "fixed" | "simulation";
  turn: number;
  step: number;
};

export type JourneyCaps = { maxSteps: number; maxOutputTokens: number };

// Object spreads carry this hook through the hosted engine, but it can
// neither come from a JSON request nor become part of the wire payload.
const dispatch = Symbol("journeyDispatch");
type Fields = Record<string, unknown> & {
  [dispatch]?: (index: number) => { evalAttempt: JourneySlot };
};

export function journeyFields(
  {
    runId,
    iterationId,
    planHash,
    inputHash,
    cellIndex,
    requestKey,
    phase,
    turn,
    step,
  }: JourneySlot,
  { maxSteps, maxOutputTokens }: JourneyCaps,
): Fields {
  let next = 0;
  return {
    evalRunId: runId,
    evalIterationId: iterationId,
    maxOutputTokens,
    [dispatch](index) {
      if (index !== next || index >= maxSteps)
        throw new Error(
          "This Journey step was already sent or exceeds the reviewed limit.",
        );
      next++;
      return {
        evalAttempt: {
          runId,
          iterationId,
          planHash,
          inputHash,
          cellIndex,
          requestKey,
          phase,
          turn,
          step: step + index,
        },
      };
    },
  };
}

export function journeyStepFields(fields: Fields | undefined, index: number) {
  return fields?.[dispatch]?.(index);
}
