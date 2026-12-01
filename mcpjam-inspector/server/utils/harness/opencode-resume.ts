import type { HarnessV1 } from "@ai-sdk/harness";
import { replaceInRegion } from "./bridge-source-patch.js";

export const REQUIRED_OPENCODE_SESSION = "OPENCODE_MCPJAM_REQUIRED_SESSION";

const original = "async function ensureSession({ client, start, emit }) {";
const guarded = original + `
  const required = process.env.${REQUIRED_OPENCODE_SESSION};
  if (required) {
    if (runtime.sessionId === required) return required;
    if (runtime.sessionId || start.resumeSessionId !== required) {
      throw new Error("The saved OpenCode session is unavailable for this Eval follow-up.");
    }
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
      const content = replaceInRegion(bridge.content, "src/bridge/index.ts", original, guarded);
      return { ...recipe, files: recipe.files.map(file => file === bridge ? { ...file, content } : file) };
    },
  };
}
