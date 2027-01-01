import type { ResolvedModelRequestPayload } from "@/shared/model-request-payload";

/**
 * Static preview for the chat Raw tab — same greet / Ada story as {@link SAMPLE_TRACE}.
 * Shape matches {@link ResolvedModelRequestPayload} from the live trace stream.
 */
export const SAMPLE_CHAT_RAW_REQUEST_PAYLOAD: ResolvedModelRequestPayload = {
  system:
    "You are a helpful assistant. Use tools when they help answer the user.\n\n## Skills\n(Snippets from installed skills would appear here in a real session.)",
  tools: {
    greet: {
      name: "greet",
      description: "Say hello to someone by name.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Who to greet" },
        },
        required: ["name"],
        additionalProperties: false,
      },
    },
  },
  messages: [
    { role: "user", content: "Use the greet tool to say hello to Ada." },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call-greet",
          toolName: "greet",
          input: { name: "Ada" },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-greet",
          toolName: "greet",
          output: {
            type: "json",
            value: { greeting: "Hello, Ada! Nice to meet you." },
          },
        },
      ],
    },
    {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "The greet tool returned a hello for Ada. Anything else you’d like to try?",
        },
      ],
    },
    { role: "user", content: "Summarize what you did in one sentence." },
  ],
};
