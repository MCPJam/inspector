import { redactConformanceReportForSharing } from "@mcpjam/sdk";
import {
  acceptsAutofillArguments,
  hasAutofillEvidence,
} from "@mcpjam/sdk/browser";
import { stableStringifyJson } from "@mcpjam/sdk/widget-runtime";
import { linksUiResource } from "../../../shared/conformance-apps-probe.js";
import { scrubDeliveredSecretsDeep } from "../../../shared/delivered-secret-registry.js";
import type {
  AutofillHistory,
  AutofillCheck,
  AutofillCorrection,
} from "../../../shared/conformance-autofill.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import type { Backend, Scope } from "./backend.js";
import type { Catalog } from "./catalog.js";

type Fields = Record<string, unknown>;

function clean<T>(value: T): T {
  return scrubDeliveredSecretsDeep(redactConformanceReportForSharing(value));
}

// Only send bounded lists of identifiers and names, never the full text of a lookup.
function identifiers(value: unknown, depth = 0): unknown {
  if (depth > 5) return;
  if (Array.isArray(value))
    return value
      .slice(0, 12)
      .map((item) => identifiers(item, depth + 1))
      .filter(Boolean);
  if (!value || typeof value !== "object") return;
  const pairs: [string, unknown][] = [];
  for (const [key, entry] of Object.entries(value).slice(0, 64)) {
    if (
      /auth|token|password|secret|cookie|header|credential|key|__proto__/i.test(
        key,
      )
    )
      continue;
    if (entry && typeof entry === "object") {
      const nested = identifiers(entry, depth + 1);
      if (nested) pairs.push([key, nested]);
    } else if (
      /(?:^|_)(?:id|uuid|guid|name|slug|handle|ref|username)$/i.test(
        key.replace(/([a-z0-9])([A-Z])/g, "$1_$2"),
      ) &&
      (typeof entry === "number" ||
        (typeof entry === "string" &&
          entry.length <= 180 &&
          entry !== "[REDACTED]"))
    ) {
      pairs.push([key, entry]);
    }
  }
  return pairs.length ? Object.fromEntries(pairs) : undefined;
}

function structuredResult(raw: unknown) {
  if (!raw || typeof raw !== "object" || ("isError" in raw && raw.isError))
    return;
  if ("structuredContent" in raw && raw.structuredContent)
    return raw.structuredContent;
  if ("content" in raw && Array.isArray(raw.content)) {
    const item = raw.content.find((entry) => entry?.type === "text");
    if (typeof item?.text !== "string" || item.text.length > 100_000) return;
    try {
      return JSON.parse(item.text);
    } catch {
      return;
    } // Only structured evidence can establish an account identifier.
  }
}

function scalarValues(value: unknown): unknown[] {
  if (value && typeof value === "object")
    return Object.values(value).flatMap(scalarValues);
  return typeof value === "number" || typeof value === "string" ? [value] : [];
}

// Behavior-only observations from other accounts have no arguments.
function historyIdentifiers(history: AutofillHistory[]) {
  return history.flatMap((call) => scalarValues(identifiers(call.arguments)));
}

export async function readAutofillEvidence(
  catalog: Catalog,
  history: AutofillHistory[],
  lookups: { toolName: string; arguments: Fields }[],
) {
  const results: { toolName: string; result: unknown }[] = [];
  const verified = new Set(historyIdentifiers(history));
  const seen = new Set<string>();
  for (const lookup of lookups.slice(0, 3)) {
    const tool = catalog.tools.find((t) => t.name === lookup.toolName);
    // Deny ambiguous tools and effects even when the model proposes them.
    if (
      !tool ||
      tool.annotations?.readOnlyHint !== true ||
      tool.annotations.destructiveHint === true ||
      !/(^|[._:/-])(list|get|read|find|search|browse|fetch|describe)(?:[._:/-]|[A-Z]|$)/.test(
        tool.name,
      ) ||
      /delete|remove|write|update|create|archive|send|revoke|secret|password|token|credential|api.?key/i.test(
        tool.name,
      ) ||
      !acceptsAutofillArguments(tool, lookup.arguments) ||
      !hasAutofillEvidence(tool.inputSchema ?? {}, lookup.arguments, verified)
    )
      continue;
    const key = stableStringifyJson(lookup);
    if (seen.has(key)) continue;
    seen.add(key);
    let value: unknown;
    try {
      value = structuredResult(
        await catalog.execute(tool.name, lookup.arguments),
      );
    } catch {
      // An optional lookup that failed provides no evidence. Other checks still run.
      continue;
    }
    if (!value || JSON.stringify(value).length > 100_000) continue;
    const result = identifiers(clean(value));
    if (!result || JSON.stringify(result).length > 8000) continue;
    results.push({ toolName: tool.name, result });
    scalarValues(result).forEach((item) => verified.add(item));
  }
  return results;
}

export async function generateInputs(
  api: Backend,
  scope: Scope,
  catalog: Catalog,
  missing: AutofillCheck[],
  history: AutofillHistory[],
) {
  const verifiedValues = historyIdentifiers(history);
  if (!missing.length) return { suggestions: [], verifiedValues };
  // Leave headroom in the backend request for checks and a second lookup pass.
  function bounded<T>(items: T[], count: number, bytes: number) {
    const kept: T[] = [];
    for (const item of items.slice(0, count)) {
      const size = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (size > bytes) continue;
      bytes -= size;
      kept.push(item);
    }
    return kept;
  }
  const body = {
    ...scope,
    tools: bounded(
      clean(
        catalog.tools.map(
          ({
            name,
            description,
            inputSchema,
            annotations,
            execution,
            outputSchema,
            _meta,
          }) => ({
            name,
            description: description?.slice(0, 1000),
            inputSchema,
            annotations,
            execution,
            hasOutputSchema: !!outputSchema,
            linksUiResource: linksUiResource(_meta),
          }),
        ),
      ),
      500,
      230000,
    ),
    prompts: bounded(clean(catalog.prompts), 100, 30000),
    events: bounded(
      clean(
        catalog.events.map(({ name, inputSchema, delivery }) => ({
          name,
          inputSchema,
          delivery,
        })),
      ),
      100,
      30000,
    ),
    checks: missing.map(({ checkId, description, suite }) => ({
      checkId,
      description,
      suite,
    })),
    history: bounded(clean(history), 250, 80000),
  };
  // Preserve valid history and schema-based inputs when the model is unavailable.
  function unavailable(error: unknown) {
    if (
      (error instanceof WebRouteError &&
        (error.code === ErrorCode.RATE_LIMITED || error.status >= 500)) ||
      (error instanceof Error && error.name === "TimeoutError")
    ) {
      return { suggestions: [], lookups: [] };
    }
    throw error;
  }
  const first = await api.post("generate", body).catch(unavailable);
  if (!first.lookups.length)
    return { verifiedValues, suggestions: first.suggestions };
  const discovery = await readAutofillEvidence(catalog, history, first.lookups);
  if (!discovery.length)
    return { verifiedValues, suggestions: first.suggestions };
  const second = await api
    .post("generate", { ...body, discovery })
    .catch(unavailable);
  return {
    suggestions: [...second.suggestions, ...first.suggestions],
    verifiedValues: [
      ...verifiedValues,
      ...discovery.flatMap((item) => scalarValues(item.result)),
    ],
  };
}

function sameInput(a: AutofillCheck, b: AutofillCheck) {
  return (
    a.scope === b.scope &&
    a.toolName === b.toolName &&
    stableStringifyJson(a.arguments ?? {}) ===
      stableStringifyJson(b.arguments ?? {})
  );
}

export function trackCorrections(
  previous: AutofillCheck[],
  next: AutofillCheck[],
): AutofillCorrection[] {
  const fixes: AutofillCorrection[] = [];
  for (const check of next) {
    const old = previous.find(
      (row) => row.checkId === check.checkId && row.suite === check.suite,
    );
    if (!old || old.source !== "ai" || check.source === "missing") continue;
    if (sameInput(old, check)) {
      check.source = "ai";
    } else if (old.toolName && check.toolName) {
      fixes.push({
        checkId: check.checkId,
        toolName: check.toolName,
        arguments: check.arguments,
        scope: check.scope,
        rejected: {
          toolName: old.toolName,
          arguments: old.arguments,
          scope: old.scope,
        },
      });
    }
  }
  return fixes;
}
