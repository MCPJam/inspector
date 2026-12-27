/**
 * A model double that answers both call shapes from one script: the SDK's
 * runner generates, and the app's eval engine (which `mcpjam test` runs)
 * streams the same answer.
 */
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";

type GenerateResult = Awaited<ReturnType<MockLanguageModelV3["doGenerate"]>>;
type StreamPart =
  Awaited<ReturnType<MockLanguageModelV3["doStream"]>>["stream"] extends ReadableStream<infer Part>
    ? Part
    : never;
type CallOptions = Parameters<MockLanguageModelV3["doGenerate"]>[0];

export type ScriptedGeneration = {
  content: Array<
    | { type: "text"; text: string }
    | { type: "tool-call"; toolCallId: string; toolName: string; input: string }
  >;
  finishReason: { unified: "stop" | "tool-calls"; raw: undefined };
  usage: {
    inputTokens: {
      total: number;
      noCache: number;
      cacheRead: undefined;
      cacheWrite: undefined;
    };
    outputTokens: { total: number; text: number; reasoning: undefined };
  };
  warnings: [];
};

export function scriptedLanguageModel(
  generate: (options: CallOptions) => ScriptedGeneration | Promise<ScriptedGeneration>
): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async (options): Promise<GenerateResult> => generate(options),
    doStream: async (options) => {
      const generated = await generate(options);
      const chunks: StreamPart[] = [{ type: "stream-start", warnings: [] }];
      generated.content.forEach((part, index) => {
        if (part.type === "text") {
          chunks.push(
            { type: "text-start", id: `t${index}` },
            { type: "text-delta", id: `t${index}`, delta: part.text },
            { type: "text-end", id: `t${index}` }
          );
        } else {
          chunks.push(part);
        }
      });
      chunks.push({
        type: "finish",
        finishReason: generated.finishReason,
        usage: generated.usage,
      });
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}
