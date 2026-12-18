import { describe, expect, it, vi } from "vitest";
import { answeredPluginForms } from "../form-setup.js";

const answer = vi.fn(async () => ({ action: "decline" as const }));
const setup = (
  host: Parameters<typeof answeredPluginForms>[0]["host"],
  clientCapabilities?: Record<string, unknown>,
  version?: string,
) =>
  answeredPluginForms({
    host,
    clientCapabilities,
    answer,
    negotiatedVersion: () => version,
  });

const PART_FORM = {
  type: "object",
  properties: {
    part: { type: "string", enum: ["cad://parts/washer-m6"] },
  },
};

describe("OpenAI forms a connection answers itself", () => {
  it("are off where the client's Forms extension is off", () => {
    expect(setup(null)).toBeUndefined();
    expect(setup({ hostStyle: "mcpjam" })).toBeUndefined();
    expect(
      setup({
        hostStyle: "chatgpt",
        mcpProfile: { apps: { pluginExtensions: { enabled: false } } },
      }),
    ).toBeUndefined();
    expect(
      setup({
        hostStyle: "chatgpt",
        mcpProfile: {
          apps: {
            pluginExtensions: { enabled: true, capabilities: { forms: false } },
          },
        },
      }),
    ).toBeUndefined();
  });

  it("claim both form extensions without dropping the default claims", () => {
    const forms = setup({ hostStyle: "chatgpt" })!;
    expect(forms.clientCapabilities).toMatchObject({
      elicitation: { form: {} },
      extensions: {
        "openai/elicitation": { form: {} },
        "io.modelcontextprotocol/ui": expect.anything(),
      },
    });
    expect(
      setup({ hostStyle: "chatgpt" }, { roots: {} })!.clientCapabilities,
    ).toEqual({
      roots: {},
      elicitation: { form: {} },
      extensions: { "openai/elicitation": { form: {} } },
    });
    expect(forms.mrtrOptions("server")).toMatchObject({
      extensionClaims: ["openai/elicitation"],
    });
  });

  it("read the schema from _meta on MRTR, and leave standard forms alone", () => {
    const forms = setup({ hostStyle: "chatgpt" })!;
    expect(
      forms.formOf("server", { message: "Plain", requestedSchema: PART_FORM }),
    ).toBeUndefined();
    expect(
      forms.formOf("server", {
        message: "Choose a CAD part",
        requestedSchema: { type: "object", properties: {} },
        _meta: { "openai/elicitation": { requestedSchema: PART_FORM } },
      }),
    ).toMatchObject({
      serverId: "server",
      message: "Choose a CAD part",
      schema: PART_FORM,
      plan: { fields: [{ name: "part" }] },
    });
    expect(
      forms.formOf("server", {
        message: "Broken",
        _meta: { "openai/elicitation": {} },
      }),
    ).toEqual({ serverId: "server", message: "Broken", schema: undefined });
  });

  it("compile a form that asks for uploads without a plan, so it can't be accepted", () => {
    const forms = setup({ hostStyle: "chatgpt" })!;
    const upload = {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string", format: "uri" },
          "x-openai-input": {
            type: "resource",
            selection: "implicit",
            options: [],
            userOptions: { kind: "file" },
          },
        },
      },
    };
    expect(
      forms.formOf("server", {
        message: "Upload",
        _meta: { "openai/elicitation": { requestedSchema: upload } },
      })?.plan,
    ).toBeUndefined();
  });

  it("answer openai/elicitation/create on a 2025 wire, and refuse it on 2026-07-28", async () => {
    const legacy = setup({ hostStyle: "chatgpt" }, undefined, "2025-11-25")!
      .extensionRequestHandlers(["server"]).server![0]!;
    expect(legacy).toMatchObject({
      method: "openai/elicitation/create",
      legacyClaim: "openai/elicitation",
      waitsForInput: true,
    });
    await legacy.handler({
      method: "openai/elicitation/create",
      params: { mode: "form", message: "Choose", requestedSchema: PART_FORM },
    });
    expect(answer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        serverId: "server",
        message: "Choose",
        plan: expect.objectContaining({ fields: [expect.anything()] }),
      }),
    );
    const modern = setup({ hostStyle: "chatgpt" }, undefined, "2026-07-28")!
      .extensionRequestHandlers(["server"]).server![0]!;
    await expect(
      modern.handler({
        method: "openai/elicitation/create",
        params: { mode: "form", message: "Choose", requestedSchema: PART_FORM },
      }),
    ).rejects.toThrow("unavailable on this wire");
  });
});
