import type { WebChatTurnRuntime } from "./web-chat-turn.js";

export function hostedAgentRuntimeOptions(
  args: Pick<
    WebChatTurnRuntime,
    | "authHeader"
    | "clientIp"
    | "abortSignal"
    | "rpcCollector"
    | "maxSteps"
    | "billingFeature"
    | "failureCapture"
    | "c"
  > & { isGuest: boolean },
): WebChatTurnRuntime {
  return {
    authHeader: args.authHeader,
    isGuest: args.isGuest,
    hostedMode: true,
    clientIp: args.clientIp,
    abortSignal: args.abortSignal,
    rpcCollector: args.rpcCollector,
    // The step ceiling is a product property of Ask MCPJam, not a billing decision.
    maxSteps: args.maxSteps,
    // The claim itself is a billing decision and is authorized on each Convex request.
    ...(args.billingFeature ? { billingFeature: args.billingFeature } : {}),
    // Every failure of this turn reaches Sentry, guests included.
    failureCapture: args.failureCapture,
    c: args.c,
  };
}
