/**
 * How `buildMock` serves a mock with sign-in: the gate in front of the MCP
 * handler, each tool's `securitySchemes` in `tools/list`, and the order an
 * anonymous call to a public tool is answered in.
 */
import type {
  CallToolResult,
  McpHttpHandler,
  Tool,
} from "@modelcontextprotocol/server";
import type { MockDefinition } from "../definition-types.js";
import {
  decideMockAuth,
  mockAuthResponse,
  mockToolRequirement,
  readMockRequestBody,
} from "./gate.js";
import type { MockAuthCaller } from "./gate.js";
import { mockAuthFaultOn } from "./fault-effects.js";
import { readMockAuth } from "./read-auth.js";
import type { MockAuthSettings } from "./read-auth.js";

/** What the host tells `buildMock` about a request to a mock with sign-in. */
export interface MockAuthHost {
  /** The person the request's mock token names, or undefined for a request with no token. */
  caller: MockAuthCaller | undefined;
  /** The resource metadata URL challenges point at (`mockAuthUrls(origin, mockId).resourceMetadata`). */
  resourceMetadata: string;
  /**
   * Whether an anonymous call to `tool`, a public tool in
   * `auth.anonymousLiveCalls`, may reach the real server now. Left out, it
   * never may, and such a call gets the miss result.
   */
  anonymousLiveCallAllowed?: (tool: string) => boolean | Promise<boolean>;
}

/** The sign-in a tool handler serves under. */
export interface MockToolAuth extends MockAuthHost {
  settings: MockAuthSettings;
  definition: Pick<MockDefinition, "tools">;
}

/**
 * The sign-in a definition asks for, with the host's answer about this
 * request; undefined for a mock with no `auth` section. A mock that asks for
 * sign-in is never served without the host's answer, so nothing is let in by
 * a host that does not know about sign-in.
 */
export function mockToolAuth(
  definition: MockDefinition,
  host: MockAuthHost | undefined
): MockToolAuth | undefined {
  const settings = readMockAuth(definition);
  if (!settings) return undefined;
  if (!host) {
    throw new Error(
      "This mock asks for sign-in, and its host passed buildMock no sign-in (options.auth), so it is not served."
    );
  }
  return { ...host, settings, definition };
}

/** `handler` behind the gate: a refused request never reaches it. */
export function gateHandler(
  handler: McpHttpHandler,
  auth: MockToolAuth
): McpHttpHandler {
  const fetch: McpHttpHandler["fetch"] = async (request, options) => {
    const decision = decideMockAuth({
      ...auth,
      body: await readMockRequestBody(request),
    });
    if (decision.kind === "http" || decision.kind === "revision")
      return mockAuthResponse(decision);
    return handler.fetch(request, options);
  };
  return {
    fetch,
    close: () => handler.close(),
    notify: handler.notify,
    bus: handler.bus,
  };
}

/**
 * Each tool with the `securitySchemes` its rule gives, at the top level (where
 * OpenAI's Apps SDK reads it) and in `_meta` (for clients whose schema drops
 * unknown fields). `no-tool-schemes` lists the tools without them, even those
 * the real server or a saved entry sets, so clients learn what a tool needs
 * only when they call it.
 */
export function withSecuritySchemes(
  tools: Tool[],
  auth: MockToolAuth | undefined
): Tool[] {
  if (!auth) return tools;
  if (mockAuthFaultOn(auth.settings.faults, "no-tool-schemes"))
    return tools.map(withoutSecuritySchemes);
  return tools.map((tool) => {
    const needs = mockToolRequirement(
      auth.settings,
      tool.name,
      auth.definition
    );
    const securitySchemes =
      needs === "open"
        ? [{ type: "noauth" }]
        : [{ type: "oauth2", scopes: [...needs] }];
    return {
      ...tool,
      securitySchemes,
      _meta: { ...tool._meta, securitySchemes },
    };
  });
}

function withoutSecuritySchemes(tool: Tool): Tool {
  const { securitySchemes: _top, ...rest } = tool as Tool & {
    securitySchemes?: unknown;
  };
  if (!rest._meta || !("securitySchemes" in rest._meta)) return rest;
  const { securitySchemes: _meta, ...meta } = rest._meta;
  return { ...rest, _meta: meta };
}

/** Whether an anonymous call to a public tool that no saved answer matched may call the real server. */
export async function anonymousLiveCall(
  auth: MockToolAuth,
  tool: string
): Promise<boolean> {
  const listed = auth.settings.anonymousLiveCalls.includes(tool);
  if (
    !listed ||
    mockToolRequirement(auth.settings, tool, auth.definition) !== "open"
  )
    return false;
  return (await auth.anonymousLiveCallAllowed?.(tool)) === true;
}

/** The answer to an anonymous call to a public tool that no saved answer matched and that makes no live call. */
export function anonymousMissResult(tool: string): CallToolResult {
  const text = `${tool} answers anonymous callers only from saved answers, and none matched this call. Sign in, or ask an editor of the mock to save an answer or turn on live calls for ${tool}.`;
  return { isError: true, content: [{ type: "text", text }] };
}
