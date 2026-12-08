import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import type { MCPCheckResult, MCPClientCheckDefinition } from "../types.js";
import { eraForProtocolVersion } from "../validation.js";
import {
  canGradeMetadata,
  collectMetadata,
  recordedMetadata,
} from "./metadata.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import {
  failedResult,
  notApplicableMessage,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const ID = "meta-key-prefix-label-chars";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

export const META_PREFIX_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  run: (ctx) => collectMetadata(ctx, metadata),
};

export function gradeMetaPrefixes(
  check: MCPCheckResult,
  observations: readonly ObservedWireMessage[],
  protocolVersion?: string
): MCPCheckResult {
  if (check.id !== ID) return check;
  // A login challenge can precede the client check's version gate.
  if (protocolVersion && check.details?.authorizationRequired) {
    const skip = notApplicableMessage(
      ID,
      eraForProtocolVersion(protocolVersion),
      protocolVersion
    );
    if (skip) return notApplicableResult(metadata, skip);
  }
  if (!canGradeMetadata(check)) return check;

  let prefixedKeys = 0;
  for (const { key, method = "server message" } of recordedMetadata(
    observations,
    protocolVersion
  )) {
    const slash = key.indexOf("/");
    if (slash <= 0) continue;
    prefixedKeys++;
    // Audit 4 covers empty labels and audit 5 covers their first and last characters.
    const label = key
      .slice(0, slash)
      .split(".")
      .find((part) => /[^A-Za-z0-9-]/.test(part));
    if (label !== undefined) {
      return failedResult(
        metadata,
        check.durationMs,
        `The _meta key ${JSON.stringify(key)} in ${method} has an invalid prefix label ${JSON.stringify(label)}. Use only letters, digits and hyphens.`,
        { method, key, label }
      );
    }
  }
  if (check.status !== "passed") return check;
  return prefixedKeys
    ? passedResult(metadata, check.durationMs, { prefixedKeys })
    : notApplicableResult(
        metadata,
        "The server sent no _meta keys with a prefix."
      );
}
