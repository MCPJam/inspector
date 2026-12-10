import { describe, expect, it } from "vitest";
import {
  PromptResponseObserver,
  RawPromptResultCapture,
} from "../../src/mcp-client-manager/prompt-response-observer.js";

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("PromptResponseObserver", () => {
  it("isolates concurrent request IDs and independent managers", async () => {
    const manager = new PromptResponseObserver();
    const otherManager = new PromptResponseObserver();
    const first = new RawPromptResultCapture();
    const second = new RawPromptResultCapture();
    const other = new RawPromptResultCapture();
    const firstResponse = deferred();
    const secondResponse = deferred();
    const otherResponse = deferred();

    const firstRequest = manager.request("server", first, async () => {
      manager.observe("server", "send", {
        jsonrpc: "2.0",
        id: 1,
        method: "prompts/get",
      });
      await firstResponse.promise;
    });
    const secondRequest = manager.request("server", second, async () => {
      manager.observe("server", "send", {
        jsonrpc: "2.0",
        id: 2,
        method: "prompts/get",
      });
      await secondResponse.promise;
    });
    const otherRequest = otherManager.request("server", other, async () => {
      otherManager.observe("server", "send", {
        jsonrpc: "2.0",
        id: 1,
        method: "prompts/get",
      });
      await otherResponse.promise;
    });

    manager.observe("server", "receive", {
      jsonrpc: "2.0",
      id: 2,
      result: { messages: ["second"] },
    });
    otherManager.observe("server", "receive", {
      jsonrpc: "2.0",
      id: 1,
      result: { messages: ["other manager"] },
    });
    manager.observe("server", "receive", {
      jsonrpc: "2.0",
      id: 1,
      result: { messages: ["first"] },
    });
    firstResponse.resolve();
    secondResponse.resolve();
    otherResponse.resolve();
    await Promise.all([firstRequest, secondRequest, otherRequest]);

    expect(first.response).toEqual({ messages: ["first"] });
    expect(second.response).toEqual({ messages: ["second"] });
    expect(other.response).toEqual({ messages: ["other manager"] });
  });
});
