/**
 * A scripted OpenAI-compatible LLM server. `HostRunner` reaches it through a
 * public custom provider (chat completions), and the built-in `openai`
 * provider and MCPJam-hosted `mcpjam/openai/…` models reach it through the
 * Responses API, so driver and Python tests run real LLM loops with no keys,
 * no network and no spend.
 *
 * Each rule matches the latest user message. Before any tool result it
 * answers with the rule's tool calls (or its text); after a tool result it
 * answers with the rule's text.
 *
 * It answers `POST …/chat/completions` and `POST …/responses`. `requests`
 * holds every parsed body; `hits` holds each request's path and the MCPJam
 * lease header it carried, if any.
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

/** One request the server answered: its path and the lease it presented. */
export type ScriptedLlmHit = { path: string; lease?: string };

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

type ResponsesInputItem = {
  type?: string;
  role?: string;
  content?: unknown;
};

/**
 * The Responses API's `input` read as chat messages: a `function_call_output`
 * is a tool message, and a message's `input_text` parts are its text.
 */
function messagesOfResponsesInput(input: unknown): ChatMessage[] {
  if (typeof input === "string") return [{ role: "user", content: input }];
  const items: ResponsesInputItem[] = Array.isArray(input) ? input : [];
  return items.map((item) => {
    if (item.type === "function_call_output")
      return { role: "tool", content: null };
    if (item.type === "function_call")
      return { role: "assistant", content: null };
    const content =
      typeof item.content === "string" || Array.isArray(item.content)
        ? item.content
        : null;
    return { role: item.role ?? item.type ?? "unknown", content };
  });
}

/** A Responses API answer carrying the same choice a chat completion would. */
function responsesBody(
  model: string,
  choice: ReturnType<typeof reply>,
  sequence: number
) {
  const { message } = choice;
  const output =
    message.tool_calls !== undefined
      ? message.tool_calls.map((call, index) => ({
          type: "function_call",
          id: `fc_${sequence}_${index}`,
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
          status: "completed",
        }))
      : [
          {
            type: "message",
            id: `msg_${sequence}`,
            role: "assistant",
            status: "completed",
            content: [
              { type: "output_text", text: message.content, annotations: [] },
            ],
          },
        ];
  return {
    id: `resp_${sequence}`,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: "completed",
    model,
    output,
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  };
}

function chatCompletionBody(
  model: string,
  choice: ReturnType<typeof reply>,
  sequence: number
) {
  return {
    id: `chatcmpl_${sequence}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, ...choice }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

export async function startScriptedLlm(script: ScriptRule[]) {
  const requests: unknown[] = [];
  const hits: ScriptedLlmHit[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://fixture").pathname;
      const chat = path.endsWith("/chat/completions");
      const responses = path.endsWith("/responses");
      if (req.method !== "POST" || (!chat && !responses)) {
        res.writeHead(404).end();
        return;
      }
      const lease = req.headers["x-mcpjam-harness-lease"];
      hits.push({
        path,
        ...(typeof lease === "string" ? { lease } : {}),
      });
      const parsed = JSON.parse(body) as {
        model: string;
        messages?: ChatMessage[];
        input?: unknown;
      };
      requests.push(parsed);
      const answer = chat
        ? chatCompletionBody(
            parsed.model,
            reply(script, parsed.messages ?? []),
            requests.length
          )
        : responsesBody(
            parsed.model,
            reply(script, messagesOfResponsesInput(parsed.input)),
            requests.length
          );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    hits,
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
