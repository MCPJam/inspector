import {
  getDefaultClientCapabilities,
  OPENAI_ELICITATION_EXTENSION,
  selectElicitationFormSchema,
  type MCPClientManager,
  type MCPClientManagerOptions,
} from "@mcpjam/sdk";
import {
  applyPluginExtensionsToClientCapabilities,
  resolvePluginExtensions,
} from "@mcpjam/sdk/host-config/internal";
import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/client";
import { installedFormClientCapabilities } from "./owned-legacy.js";
import { ownedPluginFormSchema } from "./owned-mrtr.js";
import {
  OPENAI_LEGACY_FORM_EXTENSION,
  OPENAI_LEGACY_FORM_METHOD,
  openAILegacyFormSchemas,
  parseOpenAIForm,
} from "../../../shared/plugin-extensions/wire.js";
import {
  compilePluginForm,
  ownedPluginFormProfile,
  type PluginFormPlan,
} from "../../../shared/plugin-extensions/form-plan.js";

/**
 * How a connection takes OpenAI forms (`openai/elicitation`): the claims it
 * advertises, the schema an answer is checked against, and the legacy
 * `openai/elicitation/create` handler. Chat answers with the person's form
 * card; an eval answers with the case's saved replies (`answeredPluginForms`).
 * Both claim and strip the extension the same way, so the two can't drift.
 */

type ManagedElicitationCapabilities = {
  clientCapabilities?: Record<string, unknown>;
  modernClientCapabilities?: Record<string, unknown>;
};

export type PluginExtensions = Parameters<
  typeof applyPluginExtensionsToClientCapabilities
>[1];

type LegacyBinding = NonNullable<
  Parameters<typeof installedFormClientCapabilities>[1]["legacy"]
>;
type MrtrOptions = Parameters<MCPClientManager["setMrtrInputCollector"]>[2];
type ExtensionRequestBinding = NonNullable<
  MCPClientManagerOptions["extensionRequestHandlers"]
>[string][number];

export function managedMrtrInputOptionsForServer(
  serverId: string,
  modelOptions: MrtrOptions,
  inlineFormServer: boolean,
): MrtrOptions {
  if (modelOptions || !inlineFormServer) return modelOptions;
  return {
    extensionClaims: [OPENAI_ELICITATION_EXTENSION],
    selectFormSchema: (params) => ownedPluginFormSchema(params, serverId),
  };
}

export function installManagedFormCapabilities(
  elicitation: ManagedElicitationCapabilities,
  pluginExtensions: PluginExtensions | undefined,
  legacyBinding: LegacyBinding | undefined,
  mrtr: boolean,
) {
  const installedForms = {
    ...(legacyBinding ? { legacy: legacyBinding } : {}),
    mrtr,
  };
  const install = (capabilities: Record<string, unknown> | undefined) =>
    installedFormClientCapabilities(
      capabilities && pluginExtensions
        ? applyPluginExtensionsToClientCapabilities(
            capabilities,
            pluginExtensions,
          )
        : capabilities,
      installedForms,
      pluginExtensions?.capabilities.forms,
    );

  return {
    clientCapabilities: install(elicitation.clientCapabilities),
    modernClientCapabilities: elicitation.modernClientCapabilities
      ? install(elicitation.modernClientCapabilities)
      : undefined,
  };
}

/** One OpenAI form, as this client reads it. */
export type PluginFormQuestion = {
  serverId: string;
  message: string;
  /** The form's own schema (`_meta["openai/elicitation"]` on MRTR). */
  schema: unknown;
  /** What it compiles to here; absent when this client can't show it. */
  plan?: PluginFormPlan;
};

export type PluginFormReply = {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, unknown>;
};

/** Answers OpenAI forms without a person, such as an eval's saved replies. */
export type PluginFormAnswerer = (
  question: PluginFormQuestion,
) => Promise<PluginFormReply>;

export type AnsweredPluginForms = {
  /** The connection's claims, with both OpenAI form claims added. */
  clientCapabilities: Record<string, unknown>;
  /** The legacy handler for each of the connection's servers. */
  extensionRequestHandlers(
    serverIds: readonly string[],
  ): Record<string, ExtensionRequestBinding[]>;
  /** The MRTR claims and schema selector for one server. */
  mrtrOptions(serverId: string): MrtrOptions;
  /** An MRTR request's OpenAI form, or undefined for a standard MCP form. */
  formOf(
    serverId: string,
    params: Record<string, unknown> | undefined,
  ): PluginFormQuestion | undefined;
};

/**
 * OpenAI forms for a connection that answers them itself, when the client's
 * Forms extension is on; undefined otherwise. A form that asks for uploads is
 * compiled without an upload service, so it can be declined or cancelled but
 * never accepted.
 */
export function answeredPluginForms(input: {
  host: Parameters<typeof resolvePluginExtensions>[0];
  clientCapabilities: Record<string, unknown> | undefined;
  answer: PluginFormAnswerer;
  negotiatedVersion: (serverId: string) => string | undefined;
}): AnsweredPluginForms | undefined {
  const extensions = resolvePluginExtensions(input.host);
  if (!extensions.capabilities.forms) return undefined;
  const profile = ownedPluginFormProfile(
    extensions.capabilities.fileResources === true,
    "server",
  );
  const compile = (schema: unknown) => {
    try {
      return compilePluginForm(schema, profile);
    } catch {
      return undefined;
    }
  };
  const legacy = (serverId: string): ExtensionRequestBinding => ({
    method: OPENAI_LEGACY_FORM_METHOD,
    schemas: openAILegacyFormSchemas,
    waitsForInput: true,
    legacyClaim: OPENAI_LEGACY_FORM_EXTENSION,
    handler: async (request: { params?: Record<string, unknown> }) => {
      // A 2026-07-28 wire carries forms only as MRTR rounds.
      if (input.negotiatedVersion(serverId) === "2026-07-28")
        throw new ProtocolError(
          ProtocolErrorCode.MethodNotFound,
          "Legacy extension forms are unavailable on this wire",
        );
      const params = parseOpenAIForm(request.params);
      const plan = compile(params.requestedSchema);
      return input.answer({
        serverId,
        message: params.message,
        schema: plan?.schema ?? params.requestedSchema,
        ...(plan ? { plan } : {}),
      });
    },
  });
  return {
    clientCapabilities: installManagedFormCapabilities(
      {
        // Claims added to no claims at all would replace the defaults.
        clientCapabilities:
          input.clientCapabilities ??
          (getDefaultClientCapabilities() as Record<string, unknown>),
      },
      extensions,
      undefined,
      true,
    ).clientCapabilities!,
    extensionRequestHandlers: (serverIds) =>
      Object.fromEntries(serverIds.map((id) => [id, [legacy(id)]])),
    mrtrOptions: (serverId) =>
      managedMrtrInputOptionsForServer(serverId, undefined, true),
    formOf: (serverId, params) => {
      const selected = selectElicitationFormSchema(params, {
        extensionForms: true,
      });
      if (selected.kind === "schema" && selected.source === "core") return;
      const message = typeof params?.message === "string" ? params.message : "";
      if (selected.kind === "unsupported")
        return { serverId, message, schema: undefined };
      const plan = compile(selected.schema);
      return {
        serverId,
        message,
        schema: plan?.schema ?? selected.schema,
        ...(plan ? { plan } : {}),
      };
    },
  };
}
