// One chat turn as the chat endpoints stream it (AI SDK UI message stream):
// the model calls the Weather server's `get_weather`, then answers in text.
export const USER_PROMPT = "What's the weather in Lisbon this weekend?";
export const ASSISTANT_TEXT =
  "It's sunny and 21°C in Lisbon. Pack light layers and sunglasses; a thin jacket is enough for the evenings by the river.";

const toolCallId = "call_weather_lisbon";
const textId = "txt_weather_lisbon";

export const weatherTurn = [
  { type: "start", messageId: "msg_assistant_lisbon" },
  { type: "start-step" },
  {
    type: "tool-input-start",
    toolCallId,
    toolName: "get_weather",
    dynamic: true,
  },
  {
    type: "tool-input-available",
    toolCallId,
    toolName: "get_weather",
    input: { city: "Lisbon" },
    dynamic: true,
  },
  {
    type: "tool-output-available",
    toolCallId,
    output: {
      content: [{ type: "text", text: "Lisbon: 21°C, sunny" }],
      structuredContent: {
        city: "Lisbon",
        temperature: 21,
        condition: "Sunny",
      },
    },
    dynamic: true,
  },
  { type: "finish-step" },
  { type: "start-step" },
  { type: "text-start", id: textId },
  { type: "text-delta", id: textId, delta: ASSISTANT_TEXT },
  { type: "text-end", id: textId },
  { type: "finish-step" },
  { type: "finish", finishReason: "stop" },
];
