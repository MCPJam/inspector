/**
 * Data-only checks on candidate calls. No transport or model access here:
 * both browser and hosted conformance must reject the same unsafe drafts.
 */
import { Validator, type SchemaDraft } from "@cfworker/json-schema";
import { redactConformanceReportForSharing } from "./conformance-redaction.js";
import { supportedJsonSchemaDialect } from "./mcp-client-manager/dialect-dispatch-json-schema-validator.js";
import { stableStringifyJson } from "./widget-runtime/json-utils.js";

type Args = Record<string, unknown>;

export interface AutofillTool {
  name: string;
  description?: string;
  inputSchema?: Args;
  outputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  execution?: { taskSupport?: string };
  _meta?: unknown;
}

export interface AutofillHistory {
  toolName: string;
  /** Absent on behavior hints. Never use another account's argument values. */
  arguments?: Args;
  behaviors?: readonly string[];
  checkId?: string;
  scope?: string;
}

export interface AutofillSuggestion {
  checkId: string;
  toolName: string;
  arguments: Args;
  scope?: string;
}

export interface AutofillCorrection {
  checkId: string;
  toolName: string;
  arguments?: Args;
  scope?: string;
  rejected?: { toolName: string; arguments?: Args; scope?: string };
}

function draftFor(schema: Args): SchemaDraft | undefined {
  if (schema.$schema !== undefined && typeof schema.$schema !== "string")
    return;
  switch (supportedJsonSchemaDialect(schema.$schema)) {
    case "draft07":
      return "7";
    case "draft2020":
      return "2020-12";
  }
  const uri = schema.$schema?.replace(/^http:/, "https:").replace(/#$/, "");
  if (uri === "https://json-schema.org/draft-04/schema") return "4";
  if (uri === "https://json-schema.org/draft/2019-09/schema") return "2019-09";
  return;
}

function record(value: unknown): value is Args {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeFields(value: unknown, depth = 0): boolean {
  if (depth > 16) return false;
  if (Array.isArray(value))
    return value.every((item) => safeFields(item, depth + 1));
  if (!record(value)) return value !== "[REDACTED]";
  return Object.entries(value).every(
    ([key, item]) =>
      !/(?:token|secret|password|passphrase|apikey|credential|cookie|authorization|privatekey)/.test(
        key.toLowerCase().replace(/[^a-z]/g, "")
      ) &&
      key !== "__proto__" &&
      safeFields(item, depth + 1)
  );
}

/** Unknown dialects, redactions and invalid schemas must never authorize a lookup. */
export function acceptsAutofillArguments(
  tool: AutofillTool,
  args: Args
): boolean {
  const schema = tool.inputSchema;
  if (!record(schema) || schema.$async || !record(args) || !safeFields(args))
    return false;
  const draft = draftFor(schema);
  if (!draft || (schema.type !== undefined && schema.type !== "object"))
    return false;
  try {
    const json = JSON.stringify(args);
    if (
      json.length > 10_000 ||
      JSON.stringify(redactConformanceReportForSharing(args)) !== json
    )
      return false;
    // The validator dereferences a schema in place. Don't mutate the live catalog.
    return new Validator(structuredClone(schema), draft).validate(args).valid;
  } catch {
    // A server may return a malformed schema or a dangling reference.
    return false;
  }
}

function needsEvidence(key: string, schema: unknown): boolean {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  if (
    /(^|[^a-z])(ids?|uuids?|guids?|emails?|urls?|uris?|paths?|handles?|slugs?|usernames?|refs?|keys?)$/.test(
      words
    )
  )
    return true;
  if (!record(schema)) return false;
  if (
    typeof schema.format === "string" &&
    /^(uuid|email|uri|url|hostname)$/.test(schema.format)
  )
    return true;
  return (
    typeof schema.description === "string" &&
    /\b(?:id|identifier|uuid|existing|slug|email address)\b/i.test(
      schema.description
    )
  );
}

/** Model text is allowed for examples, never as proof that an account owns a resource. */
export function hasAutofillEvidence(
  schema: Args,
  args: Args,
  verifiedValues: ReadonlySet<unknown>
): boolean {
  function check(
    value: unknown,
    field: unknown,
    contextual: boolean,
    depth: number
  ): boolean {
    if (depth > 16) return false;
    if (Array.isArray(value)) {
      const items = record(field) ? field.items : undefined;
      return value.every((child) => check(child, items, contextual, depth + 1));
    }
    if (record(value)) {
      const properties =
        record(field) && record(field.properties) ? field.properties : {};
      return Object.entries(value).every(([key, child]) => {
        const spec = Object.hasOwn(properties, key)
          ? properties[key]
          : undefined;
        return check(
          child,
          spec,
          contextual || needsEvidence(key, spec),
          depth + 1
        );
      });
    }
    if (
      record(field) &&
      (field.const === value ||
        (Array.isArray(field.enum) && field.enum.includes(value)))
    )
      return true;
    if (
      !contextual &&
      !(
        typeof value === "string" &&
        /^(?:https?:\/\/|[0-9a-f]{8}-[0-9a-f]{4}-|[^\s@]+@[^\s@]+\.)/i.test(
          value
        )
      )
    )
      return true;
    return verifiedValues.has(value);
  }
  return check(args, schema, false, 0);
}

/** Preserve the distinction between changing the chosen tool and correcting one field. */
export function rejectedAutofillInput(
  correction: AutofillCorrection,
  toolName: string,
  args: Args,
  scope?: string
): boolean {
  const rejected = correction.rejected;
  if (!rejected || rejected.toolName !== toolName) return false;
  if (correction.toolName !== toolName) return true;
  if (scope && rejected.scope === scope && correction.scope !== scope)
    return true;
  return Object.entries(rejected.arguments ?? {}).some(
    ([key, old]) =>
      stableStringifyJson(correction.arguments?.[key]) !==
        stableStringifyJson(old) &&
      stableStringifyJson(args[key]) === stableStringifyJson(old)
  );
}
