import { beforeEach, describe, expect, it, vi } from "vitest";

const listHostedPromptsMock = vi.fn();
const listHostedPromptsMultiMock = vi.fn();
const resolveHostedServerIdMock = vi.fn();

vi.mock("@/lib/config", () => ({
  HOSTED_MODE: true,
}));

vi.mock("@/lib/apis/web/prompts-api", () => ({
  getHostedPrompt: vi.fn(),
  listHostedPrompts: (...args: unknown[]) => listHostedPromptsMock(...args),
  listHostedPromptsMulti: (...args: unknown[]) =>
    listHostedPromptsMultiMock(...args),
}));

vi.mock("@/lib/apis/web/context", () => ({
  resolveHostedServerId: (...args: unknown[]) =>
    resolveHostedServerIdMock(...args),
}));

import {
  listPrompts,
  listPromptsForConformancePicker,
  listPromptsForServers,
  listPromptsPage,
} from "../mcp-prompts-api";

describe("mcp-prompts-api hosted mode", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("forwards cursor and maps nextCursor on the hosted page path", async () => {
    listHostedPromptsMock.mockResolvedValueOnce({
      prompts: [{ name: "draw" }],
      nextCursor: "page-2",
    });

    const result = await listPromptsPage("Excalidraw (App)", {
      cursor: "page-1",
    });

    expect(listHostedPromptsMock).toHaveBeenCalledWith({
      serverNameOrId: "Excalidraw (App)",
      cursor: "page-1",
    });
    expect(result).toEqual({
      prompts: [{ name: "draw" }],
      nextCursor: "page-2",
    });
  });

  it("omits nextCursor when the hosted response has none", async () => {
    listHostedPromptsMock.mockResolvedValueOnce({
      prompts: [{ name: "draw" }],
    });

    const result = await listPromptsPage("Excalidraw (App)");

    expect(listHostedPromptsMock).toHaveBeenCalledWith({
      serverNameOrId: "Excalidraw (App)",
      cursor: undefined,
    });
    expect(result).toEqual({ prompts: [{ name: "draw" }] });
    expect("nextCursor" in result).toBe(false);
  });

  it("keeps listPrompts on its historical first page", async () => {
    listHostedPromptsMock
      .mockResolvedValueOnce({
        prompts: [{ name: "first" }],
        nextCursor: "page-2",
      })
      .mockResolvedValueOnce({ prompts: [{ name: "second" }] });

    const result = await listPrompts("server");

    expect(result.map(({ name }) => name)).toEqual(["first"]);
    expect(listHostedPromptsMock).toHaveBeenCalledTimes(1);
    expect(listHostedPromptsMock).toHaveBeenCalledWith({
      serverNameOrId: "server",
      cursor: undefined,
    });
  });

  it("paginates the conformance picker through listPromptsPage", async () => {
    listHostedPromptsMock
      .mockResolvedValueOnce({
        prompts: [{ name: "first" }],
        nextCursor: "page-2",
      })
      .mockResolvedValueOnce({ prompts: [{ name: "second" }] });

    const result = await listPromptsForConformancePicker("server");

    expect(result.map(({ name }) => name)).toEqual(["first", "second"]);
    expect(listHostedPromptsMock).toHaveBeenNthCalledWith(1, {
      serverNameOrId: "server",
      cursor: undefined,
    });
    expect(listHostedPromptsMock).toHaveBeenNthCalledWith(2, {
      serverNameOrId: "server",
      cursor: "page-2",
    });
  });

  it("fails when the picker pagination cursor repeats", async () => {
    listHostedPromptsMock
      .mockResolvedValueOnce({
        prompts: [{ name: "first" }],
        nextCursor: "same",
      })
      .mockResolvedValueOnce({
        prompts: [{ name: "second" }],
        nextCursor: "same",
      });

    await expect(listPromptsForConformancePicker("server")).rejects.toThrow(
      "Couldn't load more prompts. Try again.",
    );
    expect(listHostedPromptsMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the batch hosted path for hosted guests", async () => {
    listHostedPromptsMultiMock.mockResolvedValueOnce({
      prompts: {
        "srv-excalidraw": [{ name: "draw" }],
        "srv-other": [{ name: "animate" }],
      },
    });
    resolveHostedServerIdMock
      .mockReturnValueOnce("srv-excalidraw")
      .mockReturnValueOnce("srv-other");

    const result = await listPromptsForServers([
      "Excalidraw (App)",
      "Other Server",
    ]);

    expect(listHostedPromptsMultiMock).toHaveBeenCalledWith({
      serverNamesOrIds: ["Excalidraw (App)", "Other Server"],
    });
    expect(listHostedPromptsMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      prompts: {
        "Excalidraw (App)": [{ name: "draw" }],
        "Other Server": [{ name: "animate" }],
      },
      errors: undefined,
    });
  });

  it("keeps the batch hosted path for authenticated hosted projects", async () => {
    listHostedPromptsMultiMock.mockResolvedValueOnce({
      prompts: { "srv-excalidraw": [{ name: "draw" }] },
    });
    resolveHostedServerIdMock.mockReturnValue("srv-excalidraw");

    const result = await listPromptsForServers(["Excalidraw (App)"]);

    expect(listHostedPromptsMultiMock).toHaveBeenCalledWith({
      serverNamesOrIds: ["Excalidraw (App)"],
    });
    expect(result).toEqual({
      prompts: { "Excalidraw (App)": [{ name: "draw" }] },
      errors: undefined,
    });
  });
});
