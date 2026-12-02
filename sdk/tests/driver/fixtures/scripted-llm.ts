/**
 * A scripted OpenAI-compatible chat-completions server. `HostRunner` reaches
 * it through a public custom provider, so driver and Python tests run real
 * LLM loops with no keys, no network and no spend.
 *
 * Each rule matches the latest user message. Before any tool result it
 * answers with the rule's tool calls (or its text); after a tool result it
 * answers with the rule's text.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export type ScriptRule = {
  /** A regular expression tested against the latest user message. */
  match?: string;
  toolCalls?: Array<{ name: string; arguments?: Record<string, unknown> }>;
  text?: string;
};

type ChatMessage = {
  role: string;
  content?: string | Array<{ type: string; text?: string }> | null;
};

function textOf(message: ChatMessage): string {
  if (typeof message.content === "string") return message.content;
  return (message.content ?? []).map((part) => part.text ?? "").join("");
}

export function reply(script: ScriptRule[], messages: ChatMessage[]) {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const userText = lastUser ? textOf(lastUser) : "";
  const rule =
    script.find(
      (r) => r.match === undefined || new RegExp(r.match).test(userText)
    ) ?? {};
  const afterTool = messages[messages.length - 1]?.role === "tool";
  if (!afterTool && rule.toolCalls?.length) {
    return {
      message: {
        role: "assistant",
        content: null,
        tool_calls: rule.toolCalls.map((call, index) => ({
          id: `call_${index}_${Math.random().toString(36).slice(2, 8)}`,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments ?? {}),
          },
        })),
      },
      finish_reason: "tool_calls",
    };
  }
  return {
    message: { role: "assistant", content: rule.text ?? "done" },
    finish_reason: "stop",
  };
}

export async function startScriptedLlm(script: ScriptRule[]) {
  const requests: unknown[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
        res.writeHead(404).end();
        return;
      }
      const parsed = JSON.parse(body) as {
        model: string;
        messages: ChatMessage[];
      };
      requests.push(parsed);
      const choice = reply(script, parsed.messages);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: `chatcmpl_${requests.length}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: parsed.model,
          choices: [{ index: 0, ...choice }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The `HostRunner.new` config fields that point a runner at the fake. */
export function scriptedProviderConfig(baseUrl: string) {
  return {
    model: "scripted/scripted",
    apiKey: "test-key",
    customProviders: {
      scripted: {
        name: "scripted",
        protocol: "openai-compatible" as const,
        baseUrl,
        modelIds: ["scripted"],
        apiKey: "test-key",
        useChatCompletions: true,
      },
    },
  };
}
