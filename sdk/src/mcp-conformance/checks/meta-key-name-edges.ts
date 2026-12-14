import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import type { MCPCheckResult, MCPClientCheckDefinition } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { eraForProtocolVersion } from "../validation.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableMessage,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import {
  canGradeMetadata,
  collectMetadata,
  recordedMetadata,
} from "./metadata.js";

const ID = "meta-key-name-edges";
const meta = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

export const META_KEY_NAME_CHECK: MCPClientCheckDefinition = {
  ...meta,
  run: (ctx) => collectMetadata(ctx, meta),
};

export function withRecordedMetaKeys(
  check: MCPCheckResult,
  observations: readonly ObservedWireMessage[],
  protocolVersion?: string
): MCPCheckResult {
  if (check.id !== ID) return check;
  if (protocolVersion && check.details?.authorizationRequired) {
    const skip = notApplicableMessage(
      ID,
      eraForProtocolVersion(protocolVersion),
      protocolVersion
    );
    if (skip) return notApplicableResult(meta, skip);
  }
  if (!canGradeMetadata(check)) return check;
  if (!observations.length && check.status === "passed") {
    return couldNotRunResult(
      meta,
      "No server messages were available to check."
    );
  }

  let keysChecked = 0;
  for (const { key, method } of recordedMetadata(
    observations,
    protocolVersion
  )) {
    keysChecked++;
    // With no slash the whole key is the name. Empty names are allowed.
    const name = key.slice(key.indexOf("/") + 1);
    if (!name || (/^[A-Za-z0-9]/.test(name) && /[A-Za-z0-9]$/.test(name))) {
      continue;
    }
    return failedResult(
      meta,
      check.durationMs,
      `The name in _meta key ${JSON.stringify(key)} must start and end with a letter or digit.`,
      { key, method, keysChecked }
    );
  }
  if (check.status !== "passed") return check;
  return keysChecked
    ? passedResult(meta, check.durationMs, { keysChecked })
    : notApplicableResult(meta, "The server sent no _meta keys.", {
        keysChecked,
      });
}
