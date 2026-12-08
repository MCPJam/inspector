import { PROTOCOL_CHECK_CATALOG } from "../../conformance-catalog.js";
import {
  canGradeMetadata,
  collectMetadata,
  recordedMetadata,
} from "./metadata.js";
import type { MCPCheckResult, MCPClientCheckDefinition } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { failedResult, notApplicableResult, passedResult } from "./helpers.js";

const ID = "meta-key-prefix-label-edges";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
} as const;

export const META_PREFIX_LABEL_EDGES_CHECK: MCPClientCheckDefinition = {
  ...metadata,
  run: (ctx) => collectMetadata(ctx, metadata),
};

export function gradeMetaPrefixLabelEdges(
  check: MCPCheckResult,
  observations: readonly ObservedWireMessage[],
  protocolVersion?: string
): MCPCheckResult {
  if (check.id !== ID || !canGradeMetadata(check)) return check;

  let labelsChecked = 0;
  for (const { key, method } of recordedMetadata(
    observations,
    protocolVersion
  )) {
    const slash = key.indexOf("/");
    if (slash <= 0) continue;
    for (const label of key.slice(0, slash).split(".")) {
      // Audit 4 covers empty labels. Audit 6 covers interior characters.
      if (!label) continue;
      labelsChecked++;
      if (/^[A-Za-z]/.test(label) && /[A-Za-z0-9]$/.test(label)) continue;
      return failedResult(
        metadata,
        check.durationMs,
        `The prefix label ${JSON.stringify(label)} in _meta key ${JSON.stringify(key)} must start with a letter and end with a letter or digit.`,
        {
          key,
          label,
          method,
        }
      );
    }
  }
  // A confirmed violation is decisive even when another reply was lost.
  if (check.status !== "passed") return check;
  return labelsChecked
    ? passedResult(metadata, check.durationMs, { labelsChecked })
    : notApplicableResult(
        metadata,
        "The server sent no _meta prefix labels to check."
      );
}
