/**
 * What an eval iteration's Apps and forms add to its evidence: the context
 * each App view added to a model request, each question a server asked with
 * how the run answered it, and the `@openai/mcp-extensions` version that read
 * the forms and the context. The view context also feeds the transcript that
 * `viewContextSent` grades. Each turn's share is written to that turn's
 * recorded evidence, the blob the goal judge reads.
 */
import type { TranscriptViewContext } from "@mcpjam/sdk/predicates";
import {
  pluginModelContextMessage,
  type PluginModelContext,
} from "@/shared/plugin-model-context";
import { redactSecretShapes } from "@/shared/secret-shape-redaction";
import {
  answerReadsAsSecret,
  SECRET_PLACEHOLDER,
} from "@/shared/client-session/decision-receipt";
import type { InputExchange } from "@/shared/eval-input-exchange";

/**
 * The installed `@openai/mcp-extensions`. It is bundled into the server, which
 * has no package manifest to read at run time, so the pin is kept here and a
 * test holds it to the Inspector's `package.json`.
 */
export const OPENAI_MCP_EXTENSIONS_VERSION = "0.2.2";

/** How much view context one model request keeps, over all its views. */
export const VIEW_CONTEXT_TURN_MAX_BYTES = 16 * 1024;

/** A form field's value, as MCP form replies hold them. */
type FieldValue = string | number | boolean | string[];

/** One question a server asked, and what the run sent back. */
export type QuestionEvidence = {
  promptIndex?: number;
  server?: string;
  tool?: string;
  message: string;
  mode?: "form" | "url";
  action: InputExchange["action"];
  /**
   * The values sent with an accept, by field. A list rather than an object,
   * since a form's field names need not be ones the backend stores as keys.
   */
  fields?: Array<{ name: string; value: FieldValue }>;
  byAgent?: true;
  note?: string;
};

export type AppEvidence = {
  viewContext: TranscriptViewContext[];
  questions: QuestionEvidence[];
};

const SECRET_NAMED = /\{\{secret:[A-Z_][A-Z0-9_]*\}\}/;
const encoder = new TextEncoder();

/**
 * What each view added to one model request, as the model read it: its text
 * blocks, resource links and structured content, and `[image]` for an image. The
 * request's opening line, which is MCPJam's and the same for every App, is
 * left out. Past 16 KB over the request's views the text is cut and marked.
 */
export function viewContextEntries(args: {
  promptIndex: number;
  contexts: readonly PluginModelContext[];
  toolNameOf: (instanceId: string) => string | undefined;
  scrub: <T>(value: T) => T;
}): TranscriptViewContext[] {
  let left = VIEW_CONTEXT_TURN_MAX_BYTES;
  const entries: TranscriptViewContext[] = [];
  for (const context of args.contexts) {
    const message = pluginModelContextMessage([context]);
    if (!message || !Array.isArray(message.content)) continue;
    const text = args.scrub(
      message.content
        .slice(1)
        .map((part) => (part.type === "text" ? part.text : "[image]"))
        .join("\n"),
    );
    const kept = withinBytes(text, left);
    left -= encoder.encode(kept).length;
    const toolName = args.toolNameOf(context.instanceId);
    entries.push({
      promptIndex: args.promptIndex,
      ...(toolName !== undefined && { toolName }),
      text: kept,
      ...(kept.length < text.length && { truncated: true }),
    });
  }
  return entries;
}

/** The longest start of `text` that fits in `max` UTF-8 bytes. */
function withinBytes(text: string, max: number): string {
  if (encoder.encode(text).length <= max) return text;
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (bytes + size > max) break;
    bytes += size;
    end += char.length;
  }
  return text.slice(0, end);
}

/**
 * The questions as the evidence keeps them. A saved reply's secret is already
 * its `{{secret:NAME}}` placeholder; any other value that reads as a
 * credential becomes `{{secret:?}}`, as a Playground reply's receipt keeps it.
 */
export function questionEvidence(
  questions: ReadonlyArray<{ promptIndex?: number; exchange: InputExchange }>,
): QuestionEvidence[] {
  return questions.map(({ promptIndex, exchange }) => {
    const fields = Object.entries(exchange.content ?? {}).flatMap(
      ([name, value]) => {
        const kept = keptValue(name, value);
        return kept === undefined ? [] : [{ name, value: kept }];
      },
    );
    return {
      ...(promptIndex !== undefined && { promptIndex }),
      ...(exchange.server !== undefined && { server: exchange.server }),
      ...(exchange.tool !== undefined && { tool: exchange.tool }),
      message: redactSecretShapes(exchange.message),
      ...(exchange.mode !== undefined && { mode: exchange.mode }),
      action: exchange.action,
      ...(fields.length > 0 && { fields }),
      ...(exchange.byAgent && { byAgent: true as const }),
      ...(exchange.note !== undefined && { note: exchange.note }),
    };
  });
}

/** MCP form replies hold only these types, so nothing else was sent. */
function keptValue(name: string, value: unknown): FieldValue | undefined {
  if (typeof value === "string") return keptText(name, value);
  if (Array.isArray(value)) {
    const texts = value.filter((item): item is string => typeof item === "string");
    return texts.length === value.length
      ? texts.map((item) => keptText(name, item))
      : undefined;
  }
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
    return answerReadsAsSecret(name, String(value)) ? SECRET_PLACEHOLDER : value;
  return undefined;
}

function keptText(name: string, text: string): string {
  if (SECRET_NAMED.test(text)) return redactSecretShapes(text);
  return answerReadsAsSecret(name, text) ? SECRET_PLACEHOLDER : text;
}

/** The iteration's App evidence, or `undefined` when it has none. */
export function appEvidenceOf(
  viewContext: readonly TranscriptViewContext[],
  questions?: ReadonlyArray<{ promptIndex?: number; exchange: InputExchange }>,
): AppEvidence | undefined {
  if (!viewContext.length && !questions?.length) return undefined;
  return {
    viewContext: [...viewContext],
    questions: questionEvidence(questions ?? []),
  };
}

/**
 * One turn's share, for its recorded evidence. A record that names no turn,
 * or one not written, goes with the last turn, as a span without one does.
 */
export function appEvidenceForTurn(
  evidence: AppEvidence | undefined,
  promptIndex: number,
  lastTurn: boolean,
  turns: ReadonlySet<number> = new Set([promptIndex]),
) {
  const ours = (record: { promptIndex?: number }) =>
    record.promptIndex === promptIndex ||
    (lastTurn && (record.promptIndex === undefined || !turns.has(record.promptIndex)));
  const viewContext = evidence?.viewContext.filter(ours) ?? [];
  const questions = evidence?.questions.filter(ours) ?? [];
  if (!viewContext.length && !questions.length) return undefined;
  return {
    packages: { "@openai/mcp-extensions": OPENAI_MCP_EXTENSIONS_VERSION },
    ...(questions.length > 0 && { questions }),
    ...(viewContext.length > 0 && { viewContext }),
  };
}
