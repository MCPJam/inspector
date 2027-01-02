import { describe, expect, it, vi } from "vitest";
import { MCPAuthError } from "../../src/mcp-client-manager/errors.js";
import type { MCPClientCheckContext } from "../../src/mcp-conformance/types.js";
import { PROMPT_CHECKS } from "../../src/mcp-conformance/checks/prompts.js";

const CHECK_ID = "prompt-embedded-resource-mime-type";

describe("prompt-embedded-resource-mime-type", () => {
  it("fails a missing MIME type even when another prompt needs a login", async () => {
    const check = PROMPT_CHECKS.find(({ id }) => String(id) === CHECK_ID);
    if (!check) throw new Error(`Missing ${CHECK_ID} definition`);
    const getPrompt = vi.fn(
      async (_serverId: string, params: { name: string }) => {
        if (params.name === "locked") {
          throw new MCPAuthError("Authorization required", 401);
        }
        return {
          messages: [
            {
              role: "user",
              content: {
                type: "resource",
                resource: { uri: "hello://greeting", text: "Hello" },
              },
            },
          ],
        };
      }
    );
    const context = {
      manager: { getPrompt },
      client: {},
      serverId: "server-1",
      config: {
        era: "legacy",
        checkTimeout: 1000,
        fixtures: {
          toolCalls: [],
          promptGets: [{ promptName: "locked" }, { promptName: "open" }],
        },
      },
      initializationInfo: { serverCapabilities: { prompts: {} } },
      availableTools: [],
      availablePrompts: ["locked", "open"],
      availableResources: [],
      availableResourceTemplates: [],
    } as unknown as MCPClientCheckContext;

    const result = await check.run(context);

    expect(result).toMatchObject({
      status: "failed",
      details: { missingMimeType: [{ promptName: "open", messageIndex: 0 }] },
    });
  });

  it("is a setup gap, without calling the prompt, when the pick leaves out a required argument", async () => {
    const check = PROMPT_CHECKS.find(({ id }) => String(id) === CHECK_ID);
    if (!check) throw new Error(`Missing ${CHECK_ID} definition`);
    const getPrompt = vi.fn();
    const context = {
      manager: { getPrompt },
      client: {},
      serverId: "server-1",
      config: {
        era: "legacy",
        checkTimeout: 1000,
        fixtures: { toolCalls: [], promptGets: [] },
        promptOverrides: { [CHECK_ID]: { promptName: "weather" } },
      },
      initializationInfo: { serverCapabilities: { prompts: {} } },
      availableTools: [],
      availablePrompts: ["weather"],
      requiredPromptArguments: { weather: ["city"] },
      availableResources: [],
      availableResourceTemplates: [],
    } as unknown as MCPClientCheckContext;

    const result = await check.run(context);

    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        missingInput: "promptSelection",
        missingArguments: [{ promptName: "weather", argumentNames: ["city"] }],
      },
    });
    expect(getPrompt).not.toHaveBeenCalled();
  });
});
