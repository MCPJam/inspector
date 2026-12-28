import { createHmac, timingSafeEqual } from "node:crypto";
import type { ModelAppReplay } from "../../../shared/plugin-model-app.js";
import { HOSTED_MODE } from "../../config.js";
import { getOrCreateLocalSecret } from "../../utils/local-secret-store.js";
import {
  deriveLabeledKey,
  HISTORY_PROVENANCE_SECRET_ENV,
  resolveSigningKeyRing,
} from "../../utils/signing-keys.js";
import type { PluginInstanceIdentity } from "./instances.js";
import { PluginInvocationError } from "./invocation.js";

const label = "mcpjam/model-app-replay/v1";
function replayKeys() {
  const ring = resolveSigningKeyRing({
    secretEnv: HISTORY_PROVENANCE_SECRET_ENV,
    label,
  });
  if (ring || HOSTED_MODE) return ring;
  const local = deriveLabeledKey(
    getOrCreateLocalSecret({
      fileName: "model-app-replay.key",
      envVar: "MCPJAM_LOCAL_APP_REPLAY_SECRET",
      label: "App replay key",
      productionErrorMessage: "App replay signing unavailable",
      allowLocalFileOutsideDevelopment: true,
    }),
    label,
  );
  return local && { signing: local, accepted: [local] };
}

type Binding = { hostId: string; serverId: string };
type Source = Omit<ModelAppReplay, "signature">;

// A saved result identifies a catalog entry. It carries no live instance,
// context or approval. The catalog revision binds the host, connection,
// server identity and tool declaration, including the UI resource.
function signature(
  key: Buffer,
  actor: PluginInstanceIdentity,
  binding: Binding,
  source: Source,
) {
  return createHmac("sha256", key)
    .update(JSON.stringify([
      actor.actorId, actor.subject, actor.projectId, actor.workspaceId,
      binding.hostId, binding.serverId, source.toolName, source.revision,
    ]))
    .digest();
}

export function signModelAppReplay(
  actor: PluginInstanceIdentity,
  binding: Binding,
  source: Source,
): ModelAppReplay | undefined {
  const keys = replayKeys();
  if (!keys) return undefined;
  return {
    ...source,
    signature: signature(keys.signing, actor, binding, source).toString("hex"),
  };
}

export function verifyModelAppReplay(
  actor: PluginInstanceIdentity,
  binding: Binding,
  replay: ModelAppReplay,
) {
  const saved = Buffer.from(replay.signature, "hex");
  if (!replayKeys()?.accepted.some((key) =>
    timingSafeEqual(signature(key, actor, binding, replay), saved),
  ))
    throw new PluginInvocationError("MODEL_APP_UNAVAILABLE");
}
