export const NATIVE_APP_HANDOFF = "mcpjam/nativeAppHandoff";
export const APP_HANDOFF_YIELD_TIMEOUT_MS = 5_000;

export function readNativeAppHandoff(output: unknown) {
  if (
    typeof output !== "object" ||
    output === null ||
    Object.keys(output).length !== 1 ||
    !Object.hasOwn(output, NATIVE_APP_HANDOFF)
  ) return;

  const handoff: unknown = Reflect.get(output, NATIVE_APP_HANDOFF);
  if (
    typeof handoff === "object" &&
    handoff !== null &&
    "result" in handoff &&
    "queued" in handoff &&
    typeof handoff.queued === "boolean"
  ) return { result: handoff.result, queued: handoff.queued };
}

// Give interleaved work a chance to finish after the originating action has
// been recorded. The adapter accounts for open calls at the interrupt.
const INTERLEAVED_TOOL_GRACE_MS = 1_000;

export function createNativeAppHandoff(
  signal: AbortSignal,
  yieldTurn: () => void,
) {
  let origin: string | undefined;
  let originSettled = false;
  let yielding = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hostCalls = new Set<string>();
  const nativeCalls = new Set<string>();

  const yieldIfActive = () => {
    if (closed || yielding || signal.aborted) return;
    yielding = true;
    clearTimeout(timer);
    yieldTurn();
  };
  const check = () => {
    if (!originSettled || closed || yielding || signal.aborted) return;
    if (!hostCalls.size && !nativeCalls.size) yieldIfActive();
    else timer ??= setTimeout(yieldIfActive, INTERLEAVED_TOOL_GRACE_MS);
  };

  return {
    get pending() {
      return origin !== undefined;
    },
    isOrigin(id: string) {
      return origin === id;
    },
    async runTool(
      name: string,
      invocationId: string,
      call: (unwrap: (output: unknown) => unknown) => Promise<unknown>,
    ) {
      signal.throwIfAborted();
      if (origin) throw new Error("App follow-up is queued.");
      hostCalls.add(invocationId);
      try {
        return await call((output) => {
          if (name !== "widget_call_tool" && name !== "computer") return output;
          const handoff = readNativeAppHandoff(output);
          if (!handoff) return output;
          if (handoff.queued) origin ??= invocationId;
          return handoff.result;
        });
      } finally {
        hostCalls.delete(invocationId);
        check();
      }
    },
    nativeToolStarted(id: string) {
      nativeCalls.add(id);
    },
    nativeToolCompleted(id: string, invocationId = id) {
      nativeCalls.delete(id);
      if (origin && origin === invocationId) originSettled = true;
      check();
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
