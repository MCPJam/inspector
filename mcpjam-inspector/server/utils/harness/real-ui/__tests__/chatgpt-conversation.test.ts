/**
 * A saved ChatGPT chat read into the turn's prompt, reply and tool calls. The
 * fixture is the shape a live two-server run (echo, then Excalidraw's
 * read_me and create_view) saved through MCPJam's plugins, ids shortened.
 *
 * Evidence: fixture recorded from a live chatgpt.com run.
 */
import { describe, expect, it } from "vitest";
import {
  chatgptMessages,
  chatgptReply,
  chatgptToolCalls,
  chatgptUserPrompt,
  withoutMentions,
} from "../chatgpt-conversation";

const EXCALIDRAW = "MCPJam wd7313bjf88m7mh 2bd68d84";
const ECHO = "MCPJam wd7ctcaj6w8gzv8 68243d90";
const PROMPT = 'First use the echo tool to echo the message "two servers". Then draw it.';

const call = (plugin: string, tool: string, args: Record<string, unknown>, at: number) => ({
  author: { role: "assistant" },
  recipient: "api_tool.call_tool",
  content: { content_type: "code", text: JSON.stringify({ path: `/${plugin}/link_1/${tool}`, args }) },
  create_time: at,
});
const answer = (at: number) => ({ author: { role: "tool", name: "api_tool.call_tool" }, recipient: "all", content: { content_type: "code", text: "{}" }, create_time: at });

const SAVED = {
  mapping: {
    root: { message: null },
    prompt: {
      message: {
        author: { role: "user" },
        recipient: "all",
        content: {
          content_type: "text",
          parts: [`[$mcpjam-wd7313bjf88m7mh-2bd68d84](app://asdk_app_1) [$mcpjam-wd7ctcaj6w8gzv8-68243d90](app://asdk_app_2) ${PROMPT}`],
        },
        create_time: 1,
      },
    },
    echo: { message: call(ECHO, "echo", { message: "two servers" }, 2) },
    echoed: { message: answer(2.5) },
    thoughts: { message: { author: { role: "assistant" }, recipient: "all", content: { content_type: "thoughts" }, create_time: 2.7 } },
    readMe: { message: call(EXCALIDRAW, "read_me", {}, 3) },
    read: { message: answer(3.5) },
    view: { message: call(EXCALIDRAW, "create_view", { elements: "[]" }, 4) },
    viewed: { message: answer(4.5) },
    recap: { message: { author: { role: "assistant" }, recipient: "all", content: { content_type: "reasoning_recap" }, create_time: 4.7 } },
    reply: {
      message: {
        author: { role: "assistant" },
        recipient: "all",
        content: { content_type: "text", parts: ['<badge color="success">Both tools completed</badge>\n\n1. **Echo:** echoed `two servers`.'] },
        create_time: 5,
      },
    },
  },
};

describe("a saved ChatGPT chat", () => {
  const messages = chatgptMessages(SAVED);

  it("names each plugin call by its tool, in order, with ChatGPT's time for it", () => {
    expect(chatgptToolCalls(messages)).toEqual([
      { toolName: "echo", at: new Date(2000).toISOString() },
      { toolName: "read_me", at: new Date(3000).toISOString() },
      { toolName: "create_view", at: new Date(4000).toISOString() },
    ]);
  });

  it("marks another plugin's call, and ChatGPT's own tools, as client tools", () => {
    const own = chatgptMessages({
      mapping: {
        other: { message: call("Linear", "list_issues", {}, 1) },
        search: { message: { author: { role: "assistant" }, recipient: "web.run", content: { content_type: "code", text: "{}" }, create_time: 2 } },
        odd: { message: { author: { role: "assistant" }, recipient: "api_tool.call_tool", content: { content_type: "code", text: "not json" }, create_time: 3 } },
      },
    });
    expect(chatgptToolCalls(own)).toEqual([
      { toolName: "list_issues", clientTool: true, at: new Date(1000).toISOString() },
      { toolName: "run", clientTool: true, at: new Date(2000).toISOString() },
      { toolName: "call_tool", clientTool: true, at: new Date(3000).toISOString() },
    ]);
  });

  it("reads the prompt without the plugin mentions ahead of it", () => {
    expect(chatgptUserPrompt(messages)).toBe(PROMPT);
    expect(withoutMentions("say hello")).toBe("say hello");
    expect(withoutMentions("[$a](app://x)\n[$b](app://y)  say [hello](https://example.com)")).toBe("say [hello](https://example.com)");
  });

  it("reads the last text reply, past ChatGPT's thoughts and recap, with its badge as plain text", () => {
    expect(chatgptReply(messages)).toBe("Both tools completed\n\n1. **Echo:** echoed `two servers`.");
  });
});
