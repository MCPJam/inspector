import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The hosted engine's step for the tool call running now.
 *
 * A hosted eval turn wraps its tools before handing them to the engine, with
 * no `prepareStep` bridge, so that wrap cannot tell which step a call belongs
 * to. The engine's own tool wrapper runs around it and knows the step, so it
 * names the step here for the inner wrap to read.
 */
const engineStep = new AsyncLocalStorage<number>();

export function withEngineToolStep<T>(stepIndex: number, run: () => T): T {
  return engineStep.run(stepIndex, run);
}

/** The step the engine is running this call in, when an engine wrapper is around it. */
export function engineToolStep(): number | undefined {
  return engineStep.getStore();
}
