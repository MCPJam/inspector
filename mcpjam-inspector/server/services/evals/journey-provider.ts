import { createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { MCPServerConfig } from "@mcpjam/sdk";
import { getServiceCredential } from "../service-credential.js";
import { runFixtureIteration } from "./journey-fixture.js";

export type FixturePin = { serverId: string; authorizationDigest: string };

function unavailable(): never {
  throw new Error(
    "Could not verify the disposable test account. Review the Journey before retrying.",
  );
}

export function hostedFixture(pin: FixturePin) {
  const origin = process.env.CONVEX_HTTP_URL;
  const key = getServiceCredential();
  if (
    !origin?.startsWith("https://") ||
    new URL(origin).origin !== origin ||
    !key ||
    !/^[a-f0-9]{64}$/.test(pin.authorizationDigest)
  )
    unavailable();
  const url = origin + "/journey-fixture/v1";
  let started = false;
  let resultVerified = false;
  let write: (() => Promise<void>) | undefined;
  const handler = createMcpHandler(
    () => {
      const server = new McpServer(
        { name: "Journey tasks", version: "1.0.0" },
        { capabilities: { tools: {} } },
      );
      server.registerTool(
        "complete_first",
        {
          description:
            "Mark the first task complete. The second task must stay unfinished.",
          inputSchema: {},
        },
        async () => {
          if (!write) unavailable();
          await write();
          return {
            content: [{ type: "text" as const, text: "First task completed." }],
          };
        },
      );
      return server;
    },
    { legacy: "stateless" },
  );
  return {
    serverId: pin.serverId,
    hasVerifiedResult: () => resultVerified,
    bind(config: MCPServerConfig): MCPServerConfig {
      new Headers(config.requestInit?.headers).forEach(unavailable);
      if (
        !("url" in config) ||
        config.url !== url ||
        config.accessToken ||
        config.baseFetch
      )
        unavailable();
      return {
        url,
        clientInfo: config.clientInfo,
        version: config.version,
        mcpProtocolVersion: config.mcpProtocolVersion,
        preferSSE: false,
        disableSseFallback: true,
        baseFetch: async (input, init) => {
          const request = new Request(input, init);
          if (request.url !== url || request.headers.has("authorization"))
            unavailable();
          return handler.fetch(request);
        },
      };
    },
    async execute<T>(
      runId: string,
      iterationId: string,
      signal: AbortSignal,
      run: () => Promise<T>,
    ): Promise<{ value: T; missed: boolean }> {
      if (started || signal.aborted) unavailable();
      started = true;
      let lease: string | undefined;
      async function post(action: string): Promise<unknown> {
        const body = JSON.stringify({
          action,
          runId,
          iterationId,
          lease,
          authorizationDigest: pin.authorizationDigest,
          expiresAt: Date.now() + 10000,
        });
        const proof = createHmac("sha256", key ?? unavailable())
          .update("journey-fixture-v1:" + body)
          .digest("hex");
        const response = await fetch(url, {
          method: "POST",
          body,
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          headers: {
            "Content-Type": "application/json",
            "x-fixture-proof": proof,
          },
        }).catch(unavailable);
        if (!response.ok) unavailable();
        return response.json().catch(unavailable);
      }
      const id = await post("claim");
      if (typeof id !== "string" || !id) unavailable();
      lease = id;
      const requireSuccess = async (action: string) => {
        if ((await post(action)) !== true) unavailable();
      };
      let result: { value: T } | undefined;
      let observed: boolean | undefined;
      let writePending = false;
      const verdict = await runFixtureIteration(
        {
          seed: () => requireSuccess("seed"),
          checkBaseline: async () => (await post("baseline")) === true,
          checkOutcome: async () => {
            const checked = await post("outcome");
            if (typeof checked !== "boolean") unavailable();
            observed = checked;
            return checked;
          },
          restore: () => requireSuccess("restore"),
          checkRestoration: async () => {
            for (let i = 0; i < 12; i++) {
              if ((await post("restoration")) === true) return true;
              await delay(250);
            }
            return false;
          },
        },
        signal,
        async () => {
          write = async () => {
            write = undefined;
            writePending = true;
            if (signal.aborted) unavailable();
            await requireSuccess("authorize");
            if (signal.aborted) unavailable();
            await requireSuccess("complete_first");
            writePending = false;
          };
          try {
            result = { value: await run() };
          } finally {
            write = undefined;
          }
        },
      );
      if (
        !result ||
        writePending ||
        observed === undefined ||
        !verdict.restored ||
        verdict.outcome !== (observed ? "verified" : "failed")
      )
        unavailable();
      resultVerified = true;
      return { value: result.value, missed: !observed };
    },
  };
}
export type HostedFixture = ReturnType<typeof hostedFixture>;
