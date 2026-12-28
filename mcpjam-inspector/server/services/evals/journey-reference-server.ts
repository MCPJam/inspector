import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { HttpServerConfig } from "@mcpjam/sdk";
import { z } from "zod";

export const JOURNEY_REFERENCE_VERSION = "echo-add-v1";
const REFERENCE_URL = "https://journey-reference.mcpjam.invalid/mcp";
const boundVersion = Symbol("Journey reference server version");

export type JourneyReferencePin = { serverId: string; version: string };

export function usesJourneyReferenceAddress(url: string | URL): boolean {
  try {
    const hostname = new URL(url).hostname.replace(/\.$/, "");
    const reserved = new URL(REFERENCE_URL).hostname;
    return hostname === reserved || hostname.endsWith(`.${reserved}`);
  } catch {
    return false;
  }
}

export function journeyReferenceVersion(config: object): string | undefined {
  const value = boundVersion in config ? config[boundVersion] : undefined;
  return typeof value === "string" ? value : undefined;
}

/** Only the hosted server's authorized config reaches this binder. */
export function bindJourneyReferenceServer(
  config: HttpServerConfig,
  version: string,
): HttpServerConfig {
  let hasConfiguredHeaders = false;
  new Headers(config.requestInit?.headers).forEach(() => {
    hasConfiguredHeaders = true;
  });
  if (
    version !== JOURNEY_REFERENCE_VERSION ||
    String(config.url) !== REFERENCE_URL ||
    hasConfiguredHeaders
  ) {
    throw new Error(
      "The authorized Journey reference server configuration changed.",
    );
  }
  const handler = createMcpHandler(
    () => {
      const server = new McpServer(
        {
          name: "Journey reference server",
          version: JOURNEY_REFERENCE_VERSION,
        },
        { capabilities: { tools: {} } },
      );
      server.registerTool(
        "echo",
        {
          description: "Return the supplied message.",
          inputSchema: { message: z.string().max(4096) },
          annotations: { readOnlyHint: true },
        },
        async ({ message }) => ({
          content: [{ type: "text" as const, text: `echo: ${message}` }],
        }),
      );
      server.registerTool(
        "add",
        {
          description: "Add two numbers.",
          inputSchema: { a: z.number(), b: z.number() },
          annotations: { readOnlyHint: true },
        },
        async ({ a, b }) => ({
          content: [{ type: "text" as const, text: String(a + b) }],
        }),
      );
      return server;
    },
    { legacy: "stateless" },
  );
  const bound: HttpServerConfig & { [boundVersion]: string } = {
    ...config,
    [boundVersion]: version,
    preferSSE: false,
    disableSseFallback: true,
    baseFetch: (input, init) => {
      const request = new Request(input, init);
      if (
        request.url !== REFERENCE_URL ||
        request.headers.has("authorization")
      ) {
        return Promise.resolve(new Response(null, { status: 403 }));
      }
      return handler.fetch(request);
    },
  };
  return bound;
}
