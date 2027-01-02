import { createHash } from "node:crypto";
import type { ContextCompactionSigningKey } from "@mcpjam/sdk/internal/context-compaction";
import {
  HISTORY_PROVENANCE_SECRET_ENV,
  resolveSigningKeyRing,
} from "../signing-keys.js";

const CONTEXT_COMPACTION_KEY_LABEL = "mcpjam/context-compaction/v1";

export function contextCompactionSigningKeys(
  environment: NodeJS.ProcessEnv = process.env,
): {
  current?: ContextCompactionSigningKey;
  accepted: ContextCompactionSigningKey[];
} {
  const ring = resolveSigningKeyRing({
    secretEnv: HISTORY_PROVENANCE_SECRET_ENV,
    label: CONTEXT_COMPACTION_KEY_LABEL,
    env: environment,
  });
  if (!ring) return { accepted: [] };
  const key = (value: Buffer): ContextCompactionSigningKey => ({
    id: createHash("sha256").update(value).digest("hex").slice(0, 16),
    secret: value.toString("base64url"),
  });
  return {
    current: key(ring.signing),
    accepted: ring.accepted.map(key),
  };
}
