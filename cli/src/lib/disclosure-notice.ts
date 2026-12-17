/**
 * Pre-run human-mode data-handling disclosure for hosted eval runs, persisted
 * beside `auth.json` so each disclosure digest is shown once per deployment.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PlatformEvalRunDisclosure } from "@mcpjam/sdk/platform";
import { getAuthFilePath } from "./auth-store.js";
import { writeFileAtomic } from "./atomic-write.js";

const MAX_DIGESTS_PER_ORIGIN = 20;

interface SeenDisclosureStore {
  version: 1;
  seenByOrigin: Record<string, string[]>;
}

export function disclosureSeenPath(
  env: NodeJS.ProcessEnv = process.env
): string {
  return path.join(
    path.dirname(getAuthFilePath({ env })),
    "disclosure-seen.json"
  );
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

function readSeenStore(filePath: string): SeenDisclosureStore {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    // Missing or unreadable cache fails open so the notice is still shown.
    return { version: 1, seenByOrigin: {} };
  }
  if (!parsed || typeof parsed !== "object") {
    return { version: 1, seenByOrigin: {} };
  }
  const record = parsed as Record<string, unknown>;
  const rawMap = record.seenByOrigin;
  if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) {
    return { version: 1, seenByOrigin: {} };
  }
  const seenByOrigin: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(rawMap as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      const digests = value.filter(
        (entry): entry is string => typeof entry === "string" && entry.length > 0
      );
      if (digests.length > 0) {
        seenByOrigin[key] = digests.slice(-MAX_DIGESTS_PER_ORIGIN);
      }
    }
  }
  return { version: 1, seenByOrigin };
}

export function hasSeenDisclosureDigest(
  origin: string,
  digest: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const key = normalizeOrigin(origin);
  if (!key || !digest) return false;
  const store = readSeenStore(disclosureSeenPath(env));
  return store.seenByOrigin[key]?.includes(digest) ?? false;
}

export async function markDisclosureDigestSeen(
  origin: string,
  digest: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  const key = normalizeOrigin(origin);
  if (!key || !digest) return false;
  const filePath = disclosureSeenPath(env);
  const store = readSeenStore(filePath);
  const existing = (store.seenByOrigin[key] ?? []).filter(
    (entry) => entry !== digest
  );
  existing.push(digest);
  store.seenByOrigin[key] = existing.slice(-MAX_DIGESTS_PER_ORIGIN);
  try {
    await writeFileAtomic(filePath, `${JSON.stringify(store, null, 2)}\n`, {
      createParents: true,
    });
    return true;
  } catch {
    // Unwritable config directory must never fail an eval command.
    return false;
  }
}

export function formatDisclosureNotice(
  disclosure: PlatformEvalRunDisclosure
): string {
  const lines: string[] = ["Pre-run disclosure:"];
  if (disclosure.execution) {
    const execution = disclosure.execution;
    const locus =
      execution.locus.known === true
        ? execution.locus.hosted
          ? "MCPJam-hosted"
          : "your own machine"
        : "unknown";
    lines.push(`  Execution: ${execution.engine} · ${locus}`);
    if (execution.models.length > 0) {
      for (const model of execution.models) {
        const destination = model.byok?.baseUrlHost
          ? model.byok.baseUrlHost
          : model.rail.managed
          ? `${model.rail.possibleDestinations.join(" or ")} (currently: ${
              model.rail.outcomeIfRunNow.destination
            })`
          : model.tenantEgress;
        lines.push(`  Model: ${model.modelId} — ${destination}`);
      }
    } else if (execution.modelsUnresolved) {
      lines.push(
        `  Models: not derivable — ${execution.modelsUnresolved.reason}`
      );
    }
    if (execution.sandbox.engaged) {
      lines.push(`  Sandbox: engaged (${execution.sandbox.vendor ?? "?"})`);
    }
  } else if (disclosure.executionAbsence) {
    const { kind, reason } = disclosure.executionAbsence;
    lines.push(
      kind === "ingested-run"
        ? `  Execution: none — this run was ingested, MCPJam did not execute it (${reason})`
        : `  Execution: not yet resolved — this run WILL execute and WILL call models, they are just not derivable yet (${reason})`
    );
  }
  lines.push(
    `  Capture: ${disclosure.capture.captureLevel} · reporting ${disclosure.capture.reportingMode}`
  );
  lines.push(
    `  Redaction: ${disclosure.capture.redaction.kind}` +
      (disclosure.capture.redaction.isDlp
        ? ""
        : ` — NOT a DLP system (${disclosure.capture.redaction.limitation})`)
  );
  const providerRetention = disclosure.capture.redaction.providerRetention;
  if (providerRetention) {
    const noTraining =
      providerRetention.openrouter.data_collection === "deny" &&
      providerRetention.gateway.disallowPromptTraining;
    const policy = providerRetention.zeroDataRetention
      ? noTraining
        ? "zero data retention and no training required"
        : "zero data retention required, training NOT restricted"
      : noTraining
      ? "no training required, zero data retention NOT required"
      : "zero data retention and training NOT restricted";
    lines.push(
      `  Analysis providers: ${policy} on platform-key analysis calls` +
        (providerRetention.notAppliedTo.length > 0
          ? ` — NOT applied to: ${providerRetention.notAppliedTo.join("; ")}`
          : "")
    );
  }
  lines.push(
    `  Export defaults: ${
      disclosure.capture.exportDefaults.includeContent
        ? "includes content"
        : "excludes content"
    } (${disclosure.capture.exportDefaults.note})`
  );
  const firingAnalysis = disclosure.analysis.filter(
    (touchpoint) => typeof touchpoint.fires === "string"
  );
  if (firingAnalysis.length > 0) {
    for (const touchpoint of firingAnalysis) {
      const firesLabel =
        touchpoint.fires === "auto-on-completion"
          ? "fires automatically on completion"
          : "fires only if explicitly requested";
      lines.push(
        `  Analysis: ${
          touchpoint.label
        } ${firesLabel}, may send evidence to ${touchpoint.destinations.join(
          ", "
        )}`
      );
    }
  } else {
    lines.push(
      "  Analysis: no analyzer/judge touchpoint can fire for this run"
    );
  }
  lines.push(
    disclosure.retention.effectiveToday === "kept-indefinitely"
      ? "  Retention: kept indefinitely"
      : disclosure.retention.policyDays != null
      ? `  Retention: swept after ${disclosure.retention.policyDays} day(s)`
      : "  Retention: retention not stated"
  );
  lines.push(
    disclosure.region.stated
      ? `  Region: ${disclosure.region.value}`
      : "  Region: not stated"
  );
  const engaged = disclosure.subprocessors.filter((entry) => entry.engaged);
  if (engaged.length > 0) {
    lines.push(
      `  Subprocessors: ${engaged.map((entry) => entry.vendor).join(", ")}`
    );
  }
  return lines.join("\n");
}

export async function writeDisclosureNoticeOnce(
  format: string,
  origin: string,
  disclosure: PlatformEvalRunDisclosure | undefined,
  unavailableReason: string | undefined,
  stream: Pick<NodeJS.WriteStream, "write"> = process.stdout,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  if (format !== "human") return false;
  if (!disclosure) {
    if (unavailableReason) {
      stream.write(`Pre-run disclosure unavailable: ${unavailableReason}\n`);
      return true;
    }
    return false;
  }
  const digest = disclosure.digest;
  if (digest && hasSeenDisclosureDigest(origin, digest, env)) {
    return false;
  }
  stream.write(`${formatDisclosureNotice(disclosure)}\n`);
  if (digest) {
    await markDisclosureDigestSeen(origin, digest, env);
  }
  return true;
}
