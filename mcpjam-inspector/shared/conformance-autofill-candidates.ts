import {
  absentParamHeaderDeclarations,
  acceptsAutofillArguments,
  buildMcpParamHeaders,
  EVENTS_RULE_CHECK_CATALOG,
  hasAutofillEvidence,
  MAX_REPLAY_LIMIT,
  rejectedAutofillInput,
  scanXMcpHeaderDeclarations,
} from "@mcpjam/sdk/browser";
import { linksUiResource } from "./conformance-apps-probe";
import {
  PARAM_HEADER_MISMATCH_REJECTED_CHECK,
  probeKeyFor,
  TASK_ANSWERS_CHECK,
  type ConformanceProbes,
  type InsufficientScopeProbe,
} from "./conformance-settings";
import type {
  AutofillCheck,
  AutofillPrompt,
  AutofillTool,
  ConformanceAutofillInput,
} from "./conformance-autofill";

type Input = ConformanceAutofillInput & { verified: ReadonlySet<unknown> };
type Requirement = Pick<AutofillCheck, "checkId" | "description" | "suite">;
type Args = Record<string, unknown>;

function record(value: unknown): value is Args {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A safe default is an actual declaration, never a guessed required value. */
function defaults(schema: Args | undefined): Args {
  if (!schema || !record(schema.properties) || !Array.isArray(schema.required))
    return {};
  const required = new Set(schema.required);
  return Object.fromEntries(
    Object.entries(schema.properties).flatMap(([key, field]) => {
      if (!required.has(key) || !record(field)) return [];
      if (Object.hasOwn(field, "const")) return [[key, field.const]];
      if (Object.hasOwn(field, "default")) return [[key, field.default]];
      if (Array.isArray(field.enum) && field.enum.length === 1)
        return [[key, field.enum[0]]];
      return [];
    }),
  );
}

function supportsCheck(
  input: Input,
  { checkId, suite }: Requirement,
  tool: AutofillTool,
  args: Args,
  chosen: boolean,
): boolean {
  const schema = tool.inputSchema;
  if (!schema) return false;
  if (suite === "apps") return linksUiResource(tool._meta);
  const observations =
    input.history?.filter((row) => row.toolName === tool.name) ?? [];
  const seen = (...behaviors: string[]) =>
    observations.some(
      (row) =>
        row.checkId === checkId ||
        row.behaviors?.some((b) => behaviors.includes(b)),
    );
  if (suite === "tasks") {
    const support = tool.execution?.taskSupport;
    if (support === "forbidden") return false;
    if (support === "required" || support === "optional") return true;
    // On the extension wire the server does not list taskSupport.
    return input.version === "2026-07-28" && (chosen || seen("task"));
  }
  if (checkId === "modern-tool-output-schema-conformant")
    return record(tool.outputSchema);
  if (checkId === PARAM_HEADER_MISMATCH_REJECTED_CHECK) {
    const scan = scanXMcpHeaderDeclarations(schema);
    return (
      scan.valid &&
      scan.declarations.every((d) => d.type !== "number") &&
      Object.keys(buildMcpParamHeaders(scan.declarations, args)).length > 0
    );
  }
  if (checkId === "modern-param-header-not-expected-when-absent") {
    const optional = absentParamHeaderDeclarations(schema)?.optional;
    return (
      !!optional &&
      Object.keys(buildMcpParamHeaders(optional, args)).length < optional.length
    );
  }

  // A user can select a tool for a behavior they know. The model cannot
  // establish that behavior by claiming it, or by matching a tool name.
  if (chosen) return true;
  switch (probeKeyFor(checkId)) {
    case "progressProbe":
      return checkId === "progress-values-increase"
        ? seen("progress-multiple")
        : seen("progress", "progress-multiple", "progress-values-increase");
    case "logProbe":
      return seen("logging");
    case "inputRequiredProbe":
      return seen("input-request");
    default:
      return true;
  }
}

interface Candidate {
  toolName: string;
  arguments?: Args;
  scope?: string;
  source: "manual" | "ai";
  /** The arguments originate from this user's input or a matched account. */
  observed: boolean;
  corrected?: boolean;
}

function* candidates(
  input: Input,
  req: Requirement,
  tools: readonly AutofillTool[],
  current?: InsufficientScopeProbe,
): Generator<Candidate> {
  if (current) yield { ...current, source: "manual", observed: true };
  if (input.reviewOnly) return;
  const correction = input.corrections?.find(
    (item) => item.checkId === req.checkId,
  );
  if (correction)
    yield { ...correction, source: "manual", observed: true, corrected: true };
  const relevant = (id: string) => {
    if (id === req.checkId) return true;
    const key = probeKeyFor(id);
    return !!key && key === probeKeyFor(req.checkId);
  };
  // Successful arguments are reusable only for the same tool. An observed
  // behavior can rank a tool even when we have no arguments for this account.
  const history = input.history ?? [];
  for (const row of history) {
    if (row.checkId === req.checkId && row.arguments)
      yield { ...row, source: "ai", observed: true };
  }
  if (req.suite !== "events" && !isPrompt(req)) {
    for (const row of history) {
      if (row.arguments && !row.checkId)
        yield { ...row, source: "ai", observed: true };
    }
  }
  for (const suggestion of input.suggestions ?? []) {
    if (suggestion.checkId === req.checkId)
      yield { ...suggestion, source: "ai", observed: false };
  }
  for (const suggestion of input.suggestions ?? []) {
    if (suggestion.checkId !== req.checkId && relevant(suggestion.checkId))
      yield { ...suggestion, source: "ai", observed: false };
  }
  for (const tool of tools) {
    yield {
      toolName: tool.name,
      arguments: defaults(tool.inputSchema),
      source: "ai",
      observed: false,
    };
  }
}

function isPrompt(req: Requirement) {
  return req.suite === "protocol" && req.checkId.startsWith("prompt-");
}

function risk(tool: AutofillTool) {
  return (
    tool.annotations?.readOnlyHint !== true ||
    tool.annotations?.destructiveHint === true
  );
}

// Fill only gaps and fields which independently violate the current schema.
// A valid manual draft was already returned before this fallback is considered.
function mergeFields(tool: AutofillTool, values: Args, current: Args): Args {
  const schema = tool.inputSchema;
  const fields = schema?.properties;
  const args = { ...values, ...current };
  if (!schema || !record(fields)) return args;
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(current, key) || !Object.hasOwn(fields, key)) continue;
    const field = {
      $schema: schema.$schema,
      $defs: schema.$defs,
      definitions: schema.definitions,
      type: "object",
      properties: { [key]: fields[key] },
    };
    if (
      !acceptsAutofillArguments(
        { name: tool.name, inputSchema: field },
        { [key]: current[key] },
      )
    )
      args[key] = value;
  }
  return args;
}

function choose(
  input: Input,
  req: Requirement,
  tools: readonly AutofillTool[],
  current: InsufficientScopeProbe | undefined,
  matches: (tool: AutofillTool, args: Args, chosen: boolean) => boolean,
): { check: AutofillCheck; value?: InsufficientScopeProbe } {
  const known = new Map(tools.map((tool) => [tool.name, tool]));
  const corrections =
    input.corrections?.filter((row) => row.checkId === req.checkId) ?? [];
  for (const candidate of candidates(input, req, tools, current)) {
    const tool = known.get(candidate.toolName);
    if (!tool || (current?.toolName && current.toolName !== tool.name))
      continue;
    const args =
      current?.arguments && candidate.arguments !== current.arguments
        ? mergeFields(tool, candidate.arguments ?? {}, current.arguments)
        : (candidate.arguments ?? {});
    if (
      !candidate.observed &&
      (!tool.inputSchema ||
        !hasAutofillEvidence(
          tool.inputSchema,
          candidate.arguments ?? {},
          input.verified,
        ))
    )
      continue;
    if (
      !matches(tool, args, !!current?.toolName || !!candidate.corrected) ||
      !acceptsAutofillArguments(tool, args)
    )
      continue;

    let scope = current?.scope;
    let source = candidate.source;
    if (req.suite === "oauth" && !(scope && current?.toolName)) {
      if (input.reviewOnly) continue;
      if (!candidate.corrected) source = "ai";
      // A scope must be linked to a specific tool in this account's evidence.
      const scopes =
        input.history
          ?.filter((row) => row.toolName === tool.name && row.arguments)
          .flatMap((row) => [
            ...(row.scope ? [row.scope] : []),
            ...(row.behaviors ?? [])
              .filter((entry) => entry.startsWith("scope:"))
              .map((entry) => entry.slice(6).trim()),
          ])
          .filter(Boolean) ?? [];
      if (candidate.corrected && candidate.scope)
        scopes.unshift(candidate.scope);
      const requested = scope || candidate.scope;
      scope = requested ? scopes.find((s) => s === requested) : scopes[0];
      if (!scope) continue;
    }
    if (
      source === "ai" &&
      corrections.some((row) =>
        rejectedAutofillInput(row, tool.name, args, scope),
      )
    )
      continue;
    const value: InsufficientScopeProbe = {
      ...current,
      toolName: tool.name,
      ...(current?.arguments || Object.keys(args).length
        ? { arguments: args }
        : {}),
      ...(scope ? { scope } : {}),
    };
    return {
      check: {
        ...req,
        source,
        toolName: tool.name,
        arguments: args,
        ...(scope ? { scope } : {}),
        mayWrite: risk(tool),
      },
      value,
    };
  }
  return {
    check: {
      ...req,
      source: "missing",
      ...(current
        ? { toolName: current.toolName, arguments: current.arguments }
        : {}),
    },
    value: current,
  };
}

export function chooseTool(
  input: Input,
  req: Requirement,
  current?: InsufficientScopeProbe,
) {
  const ordered = [...input.tools].sort(
    (a, b) => Number(risk(a)) - Number(risk(b)),
  );
  return choose(
    input,
    req,
    ordered,
    current,
    (tool, args, chosen) =>
      (req.checkId !== TASK_ANSWERS_CHECK ||
        !!Object.keys(current?.inputResponses ?? {}).length) &&
      supportsCheck(input, req, tool, args, chosen),
  );
}

function promptSchema(prompt: AutofillPrompt) {
  const fields = prompt.arguments ?? [];
  return {
    type: "object",
    properties: Object.fromEntries(
      fields.map((field) => [
        field.name,
        { type: "string", description: field.description },
      ]),
    ),
    required: fields
      .filter((field) => field.required)
      .map((field) => field.name),
    additionalProperties: false,
  };
}

export function preparePrompt(input: Input, req: Requirement) {
  const current = input.probes?.promptOverrides?.[req.checkId];
  const names =
    input.prompts?.map((prompt) => ({
      name: prompt.name,
      description: prompt.description,
      inputSchema: promptSchema(prompt),
      annotations: { readOnlyHint: true },
    })) ?? [];
  const content = req.checkId.includes("image")
    ? "image"
    : req.checkId.includes("audio")
      ? "audio"
      : "resource";
  const { check, value } = choose(
    input,
    req,
    names,
    current && {
      toolName: current.promptName,
      arguments: current.arguments,
    },
    (prompt, _args, chosen) =>
      chosen ||
      [prompt.name, prompt.description].some((s) =>
        s?.toLowerCase().includes(content),
      ) ||
      !!input.history?.some(
        (h) => h.checkId === req.checkId && h.toolName === prompt.name,
      ),
  );
  if (!value || check.source === "missing") return { check, value: current };
  const args = Object.fromEntries(
    Object.entries(value.arguments ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  return { check, value: { promptName: value.toolName, arguments: args } };
}

export function prepareEvents(
  input: Input,
  probes: ConformanceProbes,
  collect: (check: AutofillCheck) => void,
) {
  const existing = probes.eventsInput?.checkInputs;
  const checkInputs = { ...existing };
  for (const rule of EVENTS_RULE_CHECK_CATALOG) {
    const { id, modes, namesOffLimits, takesReplayLimit, pushOrShould } = rule;
    if (input.eventCheckIds ? !input.eventCheckIds.includes(id) : pushOrShould)
      continue;
    const current = existing?.[id];
    if (existing && !current?.enabled) continue;
    const offered =
      input.events?.filter((event) =>
        event.delivery?.some((mode) => modes.some((m) => m === mode)),
      ) ?? [];
    if (!offered.length && !current) continue;
    const tools = offered.map((event) => ({
      name: event.name,
      annotations: { readOnlyHint: true },
      inputSchema: event.inputSchema ?? {
        type: "object",
        additionalProperties: false,
      },
    }));
    const { check, value } = choose(
      input,
      {
        suite: "events",
        checkId: id,
        description: rule.description ?? rule.title,
      },
      tools,
      current?.eventName
        ? {
            toolName: current.eventName,
            arguments: current.arguments,
          }
        : undefined,
      (tool, _args, chosen) => {
        const event = offered.find((e) => e.name === tool.name);
        return namesOffLimits
          ? chosen || event?.denied === true
          : event?.denied !== true;
      },
    );
    if (value && check.source !== "missing") {
      const event = offered.find((e) => e.name === value.toolName);
      const replayLimit =
        current?.replayLimit ??
        (input.reviewOnly ? undefined : event?.replayLimit);
      const trigger = current?.trigger;
      checkInputs[id] = {
        ...current,
        enabled: true,
        eventName: value.toolName,
        arguments: value.arguments,
        ...(takesReplayLimit && replayLimit ? { replayLimit } : {}),
      };
      if (rule.usesTrigger && trigger && trigger.kind !== "wait")
        check.mayWrite = true;
      if (
        takesReplayLimit &&
        (!replayLimit ||
          !Number.isInteger(replayLimit) ||
          replayLimit < 1 ||
          replayLimit > MAX_REPLAY_LIMIT ||
          !trigger ||
          trigger.kind === "wait")
      ) {
        check.source = "missing";
      }
    } else if (!current) checkInputs[id] = { enabled: true };
    collect(check);
  }
  if (Object.keys(checkInputs).length)
    probes.eventsInput = { ...probes.eventsInput, checkInputs };
}
