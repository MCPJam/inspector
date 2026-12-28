// These identifiers cross the telemetry boundary. Never forward a custom
// endpoint, tool name, request, or the provider's free-form error message.
export const toolNameTags = {
  tool_provider: [
    "openai",
    "azure",
    "bedrock",
    "anthropic",
    "deepseek",
    "google",
    "openrouter",
    "mistral",
    "xai",
    "groq",
    "ollama",
    "mcpjam",
    "unknown",
  ],
  tool_harness: [
    "claude-code",
    "codex",
    "copilot-cli",
    "opencode",
    "cursor",
    "gemini-cli",
    "direct",
    "unknown",
  ],
  tool_restriction: ["length", "characters", "duplicate", "invalid"],
};

// Require a verdict on the name itself. A tool's input schema can also
// contain fields called "name", patterns and length constraints.
function restriction(message: string) {
  // A schema error can quote a tool whose literal name is "tool_name".
  // Ignore the identifier while keeping diagnostic paths like 'tools[0].name'.
  const text = message
    .slice(0, 4096)
    .toLowerCase()
    .replace(
      /\b(tool|function)\s+(['"`])(?!tools(?:\[\d+\]|\.\d+)\.)[^'"`\n]*\2/g,
      "$1"
    );
  const field =
    /\btools(?:\[\d+\]|\.\d+)\.(?:(?:function|custom|toolspec|function_declarations\[\d+\])\.)?name\b|\b(?:tool|function)[ _-]names?\b/;
  const match = field.exec(text);
  if (!match) return;
  const before = text.slice(Math.max(0, match.index - 48), match.index);
  const after = text
    .slice(match.index + match[0].length)
    .split(/\n|;\s*/)[0]
    .slice(0, 220);
  if (/^\.(?:parameters|properties|input_schema)\b/.test(after)) return;
  if (/^\s+contains more than one colon\b/.test(after)) return "characters";
  if (
    /too long|maximum length|max_length|at most|shorter than|length (?:must|constraint)|\d+ characters? or (?:less|fewer)/.test(
      after
    )
  )
    return "length";
  if (
    /must (?:match|conform|start|begin)|pattern|regular expression|regex|allowed characters|invalid character|can only contain|must only contain/.test(
      after
    )
  )
    return "characters";
  if (
    /duplicate\s*$/.test(before) ||
    /must be unique|already (?:used|exists)|duplicate/.test(after)
  )
    return "duplicate";
  if (
    /(?:invalid|malformed|unsupported|illegal|rejected)(?:[_ -](?:value )?for)?[: '"_\x60-]*$/.test(
      before
    ) ||
    /^\s*[:'"]?\s*(?:is |are )?(?:invalid|malformed|illegal|not valid|rejected)\b/.test(
      after
    )
  )
    return "invalid";
  return undefined;
}

export function toolNameRejectionTags(
  error: unknown,
  provider?: string,
  harness = "direct"
) {
  // Retry wrappers keep the upstream error in cause or lastError.
  let current = error;
  for (let depth = 0; depth < 3 && current; depth++) {
    const err: Record<string, unknown> | undefined =
      typeof current === "object"
        ? (current as Record<string, unknown>)
        : undefined;
    const message = typeof current === "string" ? current : err?.message;
    const reason =
      (typeof message === "string" && restriction(message)) ||
      (typeof err?.details === "string" && restriction(err.details)) ||
      (err?.code === "invalid_tool_name" && "invalid") ||
      (err?.code === "invalid_function_name" && "invalid");
    if (reason)
      return {
        surface: "tool_naming",
        tool_provider:
          provider && toolNameTags.tool_provider.includes(provider)
            ? provider
            : "unknown",
        tool_harness: toolNameTags.tool_harness.includes(harness)
          ? harness
          : "unknown",
        tool_restriction: reason,
      };
    current = err?.cause ?? err?.lastError ?? err?.data;
  }
  return undefined;
}

// HostRunner is reachable from the browser bundle. Only the Node entry
// installs a reporter so browser consumers never load Node's Sentry client.
type Capture = (tags: Record<string, string>) => void | Promise<void>;
export const toolNameReporter: { capture?: Capture } = {};

// A failed diagnostic must never replace the provider's original error.
export async function reportToolNameRejection(
  error: unknown,
  provider?: string,
  harness?: string,
  capture: Capture | undefined = toolNameReporter.capture
): Promise<boolean> {
  if (!capture) return false;
  try {
    const tags = toolNameRejectionTags(error, provider, harness);
    if (!tags) return false;
    await capture(tags);
    return true;
  } catch {
    return false;
  }
}
