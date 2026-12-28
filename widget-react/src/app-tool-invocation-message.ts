import type { AppToolInvocationRecord } from "./app-tools-registry";

/** Mirror the model-visible result without exposing raw structured content or metadata. */
export function appToolInvocationMessage(
  args: Omit<AppToolInvocationRecord, "invokedAtMs">,
) {
  return {
    ...(args.chatSessionId ? { chatSessionId: args.chatSessionId } : {}),
    ...(args.appSessionScopeId
      ? { appSessionScopeId: args.appSessionScopeId }
      : {}),
    alias: args.alias,
    toolName: args.rawName,
    appName: args.appName,
    ...(args.initiatedBy ? { initiatedBy: args.initiatedBy } : {}),
    arguments: args.input,
    result: {
      content: args.raw.content,
      ...(args.raw.isError ? { isError: true } : {}),
    },
  };
}
