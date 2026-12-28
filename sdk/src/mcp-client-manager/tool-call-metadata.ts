/**
 * Request `_meta` entries a host attaches to one model tool call.
 *
 * The AI SDK hands each tool's `execute` an options object, and every layer
 * between the model and the manager forwards it: the trace wrapper, the
 * cancellation and step-up gates, the converted tool. The entries ride that
 * object under a symbol, so a layer that spreads it keeps them, and the
 * manager's tool closure passes them to `executeTool` as `metadata`, which
 * becomes the `tools/call` request's `_meta` on every leg and retry of the
 * call. A per-server provider could not do this: two parallel calls to one
 * server need two values.
 */

/** Request `_meta` entries for one tool call. */
export type ToolCallMetadata = Readonly<Record<string, unknown>>;

// `Symbol.for`, so two copies of the SDK bundle agree on the key.
const TOOL_CALL_METADATA = Symbol.for("mcpjam.toolCallMetadata");

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === "object" && value !== null;
}

function isMetadata(value: unknown): value is ToolCallMetadata {
  return isRecord(value) && !Array.isArray(value);
}

/**
 * New execution options that also carry `metadata`. An entry already present
 * wins, so when two layers attach the same key the outer one, which ran
 * first, is the one sent.
 */
export function withToolCallMetadata<T extends object>(
  executionOptions: T,
  metadata: ToolCallMetadata
): T {
  const present = toolCallMetadataOf(executionOptions);
  return {
    ...executionOptions,
    [TOOL_CALL_METADATA]: { ...metadata, ...present },
  };
}

/** The entries a caller attached to these options, if any. */
export function toolCallMetadataOf(
  executionOptions: unknown
): ToolCallMetadata | undefined {
  if (!isRecord(executionOptions)) return undefined;
  const metadata = executionOptions[TOOL_CALL_METADATA];
  return isMetadata(metadata) && Object.keys(metadata).length > 0
    ? metadata
    : undefined;
}
