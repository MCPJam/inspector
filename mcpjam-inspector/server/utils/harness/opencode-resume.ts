import type { HarnessV1 } from "@ai-sdk/harness";
import { replaceInRegion } from "./bridge-source-patch.js";

export const OPENCODE_EVAL_BRIDGE = "OPENCODE_MCPJAM_EVAL_BRIDGE";
export const REQUIRED_OPENCODE_SESSION = "OPENCODE_MCPJAM_REQUIRED_SESSION";

const original = "async function ensureSession({ client, start, emit }) {";
const originalUsage = "total: value.input,\n\t\t\tnoCache: Math.max(0, value.input - cacheRead),";
const inclusiveUsage = "total: value.input + cacheRead + value.cache.write,\n\t\t\tnoCache: value.input,";
const guarded = original + `
  const evalBridge = process.env.${OPENCODE_EVAL_BRIDGE} === "1";
  const required = process.env.${REQUIRED_OPENCODE_SESSION} ||
    (evalBridge ? runtime.sessionId || start.resumeSessionId : undefined);
  if (required) {
    if (start.resumeSessionId !== required || (runtime.sessionId && runtime.sessionId !== required)) {
      throw new Error("The saved OpenCode session is unavailable for this Eval follow-up.");
    }
    if (runtime.sessionId === required) return required;
    const existing = await legacySessionGet({ client, sessionId: required });
    if (!existing || existing.error || readSessionId(existing.data) !== required) {
      throw new Error("The saved OpenCode session is unavailable for this Eval follow-up.");
    }
    runtime.sessionId = required;
    emit({ type: "bridge-thread", threadId: required });
    return required;
  }`;

/** Hosted and local builds consume the same guard from the pinned OpenCode bridge. */
export function withOpenCodeResumeGuard<T extends HarnessV1>(adapter: T): T {
  const bootstrap = adapter.getBootstrap?.bind(adapter);
  if (!bootstrap) throw new Error("The OpenCode harness has no bootstrap recipe.");
  return {
    ...adapter,
    async getBootstrap(...args: Parameters<typeof bootstrap>) {
      const recipe = await bootstrap(...args);
      const bridge = recipe.files.find(file => file.path === `${recipe.bootstrapDir}/bridge.mjs`);
      if (!bridge || typeof bridge.content !== "string") throw new Error("The OpenCode recipe has no bridge.mjs.");
      const withResume = replaceInRegion(bridge.content, "src/bridge/index.ts", original, guarded);
      const content = replaceInRegion(withResume, "src/bridge/opencode-usage.ts", originalUsage, inclusiveUsage);
      return { ...recipe, files: recipe.files.map(file => file === bridge ? { ...file, content } : file) };
    },
  };
}
