/**
 * Compact human-mode data-handling notice for hosted eval runs, persisted
 * beside `auth.json` so each disclosure digest is shown once per deployment.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PlatformEvalRunDisclosure } from "@mcpjam/sdk/platform";
import { getAuthFilePath } from "./auth-store.js";
import { writeFileAtomic } from "./atomic-write.js";

export const DATA_HANDLING_DOCS_URL =
  "https://docs.mcpjam.com/sdk/concepts/enterprise-evals";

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
  const locus = disclosure.execution
    ? disclosure.execution.locus.known === true
      ? disclosure.execution.locus.hosted
        ? "MCPJam-hosted"
        : "local"
      : "unknown host"
    : disclosure.executionAbsence?.kind === "ingested-run"
    ? "ingested"
    : "unresolved host";
  const retention =
    disclosure.retention.effectiveToday === "kept-indefinitely"
      ? "kept until deleted"
      : `swept after ${disclosure.retention.policyDays ?? "?"} day(s)`;
  const capture = `${disclosure.capture.captureLevel} capture`;
  const redaction = disclosure.capture.redaction.isDlp
    ? "DLP redaction"
    : `${disclosure.capture.redaction.kind} redaction (not DLP)`;
  return [
    `Data handling: ${locus}, ${capture}, ${redaction}, retention ${retention}.`,
    `Details & subprocessors: ${DATA_HANDLING_DOCS_URL}`,
  ].join("\n");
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
