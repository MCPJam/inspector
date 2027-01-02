import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";

/** Use the API selected for this request. The model ID alone cannot identify a custom endpoint. */
type ToolNameTarget = {
  provider?: string;
  protocol?: string;
  /** Also reserve names that discovery hides from this request. */
  reservedToolNames?: readonly string[];
  modelId?: string;
  harness?: string;
  /** Routing characters included in Claude Code's 128-character limit. */
  reservedPrefixLength?: number;
};

type NameRules = {
  source: string;
  limit?: number;
  lengthSource?: string;
  allowDotsAndColons?: boolean;
};

function nameRules({
  provider,
  protocol,
  modelId,
  harness,
}: ToolNameTarget): NameRules | undefined {
  if (provider === "custom" || provider?.startsWith("custom:")) {
    if (protocol === "anthropic-compatible") provider = "anthropic";
    if (protocol === "openai-compatible") provider = "openai";
  }
  // OpenRouter accepts both vendor/model and openrouter/vendor/model IDs.
  // Only use an explicit model family. Auto routing has no known target.
  if (provider === "openrouter") {
    const id = modelId?.replace(/^openrouter\//, "");
    const vendor = id?.match(
      /^(openai|anthropic|google|deepseek|mistralai)\/[^/]+$/
    )?.[1];
    provider = vendor === "mistralai" ? "mistral" : vendor;
  }
  switch (provider) {
    case "azure":
    case "bedrock":
    case "mistral":
      return { source: provider, limit: 64 };
    case "openai":
    case "deepseek":
    case "anthropic":
      return { source: provider, limit: 128 };
    case "google":
      // Gemini's FunctionDeclaration allows dots and colons. Claude Code
      // replaces those characters in its tool names even for a permissive model.
      if (harness === "claude-code")
        return { source: harness, limit: 128, lengthSource: provider };
      return { source: provider, limit: 128, allowDotsAndColons: true };
    default:
      return harness === "claude-code" ? { source: harness } : undefined;
  }
}

type ToolRename = {
  originalName: string;
  modelName: string;
  reasons: string[];
};
type OnToolRenames = (renames: ToolRename[]) => void;

type WrappableModel = Parameters<typeof wrapLanguageModel>[0]["model"];
type CallOptions = Parameters<
  NonNullable<LanguageModelMiddleware["transformParams"]>
>[0]["params"];

export interface ToolNameAliases {
  /** The name the provider sees for `name`. */
  toWire(name: string): string;
  /** The original name for a name the provider sent back. */
  fromWire(name: string): string;
}

/** Reserve unchanged names first, then assign aliases in stable order. */
export function createToolNameAliases(
  names: Iterable<string>,
  target: ToolNameTarget = {}
): ToolNameAliases & { renameFor(name: string): ToolRename | undefined } {
  const rules = nameRules(target);
  if (!rules) {
    return {
      renameFor: () => undefined,
      toWire: (name) => name,
      fromWire: (name) => name,
    };
  }
  const available = 128 - (target.reservedPrefixLength ?? 0);
  const qualifiedLimit =
    target.harness === "claude-code" &&
    available < 128 &&
    available <= (rules.limit ?? 128);
  if (qualifiedLimit) {
    if (available < 1) throw new Error("Claude Code tool prefix is too long");
    rules.limit = available;
    rules.lengthSource = "claude-code";
  }
  const invalid = rules.allowDotsAndColons
    ? /[^a-zA-Z0-9_.:-]/g
    : /[^a-zA-Z0-9_-]/g;
  // Gemini checks the first character and rejects even separated colons
  // (a:b:c). Replace both parts of a namespace separator like srv::tool.
  const invalidStart = /^[0-9.:-]/;
  const multipleColons = (name: string) =>
    name.indexOf(":") !== name.lastIndexOf(":");
  const sanitize = (name: string) => {
    let alias = name.replace(invalid, "_");
    if (rules.allowDotsAndColons) {
      if (multipleColons(alias)) alias = alias.replace(/:/g, "_");
      alias = alias.replace(invalidStart, "_");
    }
    return alias.slice(0, rules.limit) || "tool";
  };
  const taken = new Set<string>();
  const unsafe: string[] = [];
  const candidates = new Set(names);
  for (const name of target.reservedToolNames ?? []) candidates.add(name);
  for (const name of candidates) {
    if (sanitize(name) === name) taken.add(name);
    else unsafe.push(name);
  }
  const renames = new Map<string, ToolRename>();
  const fromWire = new Map<string, string>();
  for (const name of unsafe.sort()) {
    const base = sanitize(name);
    let alias = base;
    for (let n = 2; taken.has(alias); n++) {
      const suffix = `_${n}`;
      alias =
        base.slice(0, rules.limit && rules.limit - suffix.length) + suffix;
    }
    taken.add(alias);
    const reasons: string[] = [];
    const matches = name.match(invalid);
    const replaced = new Set(matches);
    if (replaced.delete(".")) reasons.push("dots");
    if (replaced.delete("/")) reasons.push("slashes");
    if (replaced.size) reasons.push("characters");
    if (rules.allowDotsAndColons) {
      if (invalidStart.test(name)) reasons.push("google-first-character");
      if (multipleColons(name)) reasons.push("google-multiple-colons");
    }
    const tooLong = rules.limit && name.length > rules.limit;
    if (tooLong)
      reasons.push(
        qualifiedLimit
          ? "claude-code-qualified-length"
          : `length-${rules.limit}`
      );
    if (alias !== base) reasons.push("collision");
    if (!tooLong || !rules.lengthSource || matches) {
      reasons.push(`rule-${rules.source}`);
    }
    if (
      tooLong &&
      rules.lengthSource &&
      !reasons.includes(`rule-${rules.lengthSource}`)
    )
      reasons.push(`rule-${rules.lengthSource}`);
    renames.set(name, { originalName: name, modelName: alias, reasons });
    fromWire.set(alias, name);
  }
  return {
    renameFor: (name) => renames.get(name),
    toWire: (name) => renames.get(name)?.modelName ?? sanitize(name),
    fromWire: (name) => fromWire.get(name) ?? name,
  };
}

/** Rename the `toolName` of a tool-call / tool-result / tool-input part. */
export function renameToolNamePart<T>(
  part: T,
  rename: (name: string) => string
): T {
  if (!part || typeof part !== "object" || !("toolName" in part)) return part;
  const { toolName } = part as { toolName: unknown };
  if (typeof toolName !== "string") return part;
  const renamed = rename(toolName);
  return renamed === toolName ? part : { ...part, toolName: renamed };
}

/** Rename tool names inside message content; unchanged messages keep identity. */
export function renameToolNamesInMessages<
  T extends { role: string; content: unknown },
>(messages: T[], rename: (name: string) => string): T[] {
  let changed = false;
  const next = messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const content = message.content.map((part) =>
      renameToolNamePart(part, rename)
    );
    if (
      content.every((part, i) => part === (message.content as unknown[])[i])
    ) {
      return message;
    }
    changed = true;
    return { ...message, content };
  });
  return changed ? next : messages;
}

const aliasesByCall = new WeakMap<CallOptions, ToolNameAliases>();

function providerSafeToolNamesMiddleware(
  getShown?: () => readonly string[] | undefined,
  onRenames?: OnToolRenames,
  target?: ToolNameTarget
): LanguageModelMiddleware {
  return {
    transformParams: async ({ params }) => {
      const names = (params.tools ?? []).map((tool) => tool.name);
      // A custom endpoint can receive history from a different connection
      // or tool list. Its old calls must not borrow a live tool's alias.
      if (target?.protocol) {
        for (const message of params.prompt) {
          if (!Array.isArray(message.content)) continue;
          for (const part of message.content) {
            if ("toolName" in part) names.push(part.toolName);
          }
        }
      }
      const aliases = createToolNameAliases(names, target);
      const selected = getShown?.();
      const shown = selected && new Set(selected);
      const renames: ToolRename[] = [];
      const tools = params.tools
        ?.filter((tool) => !shown || shown.has(tool.name))
        .map((tool) => {
          const rename = aliases.renameFor(tool.name);
          if (tool.type !== "function" || !rename) return tool;
          renames.push(rename);
          return { ...tool, name: rename.modelName };
        });
      if (renames.length) onRenames?.(renames);
      const toolChoice = renameToolNamePart(params.toolChoice, aliases.toWire);
      const prompt = renameToolNamesInMessages(params.prompt, aliases.toWire);
      if (
        prompt === params.prompt &&
        toolChoice === params.toolChoice &&
        !target?.reservedToolNames?.some(aliases.renameFor) &&
        params.tools?.length === tools?.length &&
        tools?.every((tool, i) => tool === params.tools?.[i]) !== false
      ) {
        return params;
      }
      const next = { ...params, tools, toolChoice, prompt };
      aliasesByCall.set(next, aliases);
      return next;
    },
    wrapGenerate: async ({ doGenerate, params }) => {
      const result = await doGenerate();
      const aliases = aliasesByCall.get(params);
      if (!aliases) return result;
      return {
        ...result,
        content: result.content.map((part) =>
          renameToolNamePart(part, aliases.fromWire)
        ),
      };
    },
    wrapStream: async ({ doStream, params }) => {
      const result = await doStream();
      const aliases = aliasesByCall.get(params);
      if (!aliases) return result;
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              controller.enqueue(renameToolNamePart(part, aliases.fromWire));
            },
          })
        ),
      };
    },
  };
}

/**
 * Wrap `model` so tool names a provider would reject are aliased on the way
 * out and restored on the way back. A no-op for calls whose names are all
 * already safe.
 */
export function withProviderSafeToolNames(
  model: WrappableModel,
  getShown?: () => readonly string[] | undefined,
  onRenames?: OnToolRenames,
  target?: ToolNameTarget
) {
  return wrapLanguageModel({
    model,
    middleware: providerSafeToolNamesMiddleware(getShown, onRenames, target),
  });
}
