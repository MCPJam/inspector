/**
 * S007 `modern-declared-list-answered` (2026-07-28 only).
 *
 * server/tools.mdx :62 "Servers that declare the `tools` capability MUST
 * respond to `tools/list` requests with the set of tools currently available";
 * the same MUST is in server/prompts.mdx :57 and server/resources.mdx :74.
 *
 * The check reads the list calls the run already made, so it sends nothing of
 * its own.
 */

import { describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import type {
  MCPCheckId,
  MCPCheckResult,
} from "../../src/mcp-conformance/types.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const ID: MCPCheckId = "modern-declared-list-answered";
const LISTS = [
  ["tools", "tools/list"],
  ["prompts", "prompts/list"],
  ["resources", "resources/list"],
] as const;
type Capability = (typeof LISTS)[number][0];

interface ServeOptions {
  /** Capabilities discovery leaves out. */
  undeclare?: Capability[];
  /** Methods answered with this JSON-RPC error instead of the list. */
  refuse?: Record<
    string,
    { code: number; message: string; httpStatus?: number }
  >;
  /** Methods answered with a result that is not a list. */
  malformed?: string[];
}

async function run(options: ServeOptions = {}, protocolVersion = "2026-07-28") {
  const handler = createFixtureHandler();
  const methods: string[] = [];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion,
    checkTimeout: 5_000,
    checkIds: [ID],
    readinessIds: [],
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const method = request.headers.get("Mcp-Method") ?? request.method;
      methods.push(method);
      const refusal = options.refuse?.[method];
      if (refusal || options.malformed?.includes(method)) {
        const { id } = (await request.clone().json()) as { id: unknown };
        if (refusal) {
          const { httpStatus = 200, ...error } = refusal;
          return Response.json(
            { jsonrpc: "2.0", id, error },
            { status: httpStatus }
          );
        }
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            resultType: "complete",
            tools: "none",
            prompts: "none",
            resources: "none",
          },
        });
      }
      const response = await handler.fetch(request);
      if (method !== "server/discover" || !options.undeclare?.length) {
        return response;
      }
      const body = await response.json();
      for (const capability of options.undeclare) {
        delete body.result.capabilities[capability];
      }
      return Response.json(body, { headers: response.headers });
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`${ID} was not produced`);
  return { check, methods, result };
}

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

describe("S007: a declared capability's list call is answered (2026-07-28)", () => {
  it("P1: passes a server that answers every declared list", async () => {
    const { check } = await run();

    expect(verdict(check)).toBe("passed");
    expect(check.details).toMatchObject({
      answeredLists: ["tools/list", "prompts/list", "resources/list"],
    });
  });

  it.each(LISTS)(
    "F1: fails a server that declares %s and answers %s with -32601",
    async (capability, method) => {
      const { check } = await run({
        refuse: { [method]: { code: -32601, message: "Method not found" } },
      });

      expect(verdict(check)).toBe("failed");
      expect(check.error?.message).toContain(
        `The server declares ${capability} but answered ${method} with JSON-RPC error -32601`
      );
      expect(check.details).toMatchObject({ refusedLists: [method] });
    }
  );

  it("names the JSON-RPC error of a 2026-07-28 refusal sent as HTTP 404", async () => {
    // streamable-http: an unknown method is HTTP 404 with a -32601 body. The
    // client raises it as an HTTP error, not as a JSON-RPC one.
    const { check } = await run({
      refuse: {
        "tools/list": {
          code: -32601,
          message: "Method not found",
          httpStatus: 404,
        },
      },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "The server declares tools but answered tools/list with HTTP 404 and JSON-RPC error -32601 (Method not found)."
    );
  });

  it("fails a declared list answered with any other JSON-RPC error", async () => {
    const { check } = await run({
      refuse: { "tools/list": { code: -32603, message: "Internal error" } },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "answered tools/list with JSON-RPC error -32603"
    );
  });

  it("fails -32602 like any other JSON-RPC error", async () => {
    // One answer for one rule: Capabilities Consistent failed this when it
    // graded declared lists, and S007 keeps that answer.
    const { check } = await run({
      refuse: { "tools/list": { code: -32602, message: "Invalid cursor" } },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "answered tools/list with JSON-RPC error -32602"
    );
  });

  it("could not run when something in front of the server answered 502", async () => {
    // A 5xx may come from a gateway, so it says nothing about the server.
    const { check } = await run({
      refuse: {
        "tools/list": { code: -32603, message: "Bad gateway", httpStatus: 502 },
      },
    });

    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain(
      "The run got no answer to tools/list"
    );
  });

  it("names every refused list", async () => {
    const { check } = await run({
      refuse: {
        "tools/list": { code: -32601, message: "Method not found" },
        "resources/list": { code: -32601, message: "Method not found" },
      },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.details).toMatchObject({
      refusedLists: ["tools/list", "resources/list"],
    });
    expect(check.error?.message).toContain("tools/list");
    expect(check.error?.message).toContain("resources/list");
  });

  it("S1: is not applicable when the server declares none of the three", async () => {
    const { check, methods } = await run({
      undeclare: ["tools", "prompts", "resources"],
    });

    expect([check.status, check.skipReason, check.error?.message]).toEqual([
      "skipped",
      "not-applicable",
      "The server declares none of tools, prompts or resources, so there is no list call it must answer.",
    ]);
    expect(methods).not.toContain("tools/list");
  });

  it("grades only the declared lists", async () => {
    // tools is not declared, so the client never lists it: nothing to grade.
    const { check, methods } = await run({ undeclare: ["tools"] });

    expect(verdict(check)).toBe("passed");
    expect(check.details).toMatchObject({
      answeredLists: ["prompts/list", "resources/list"],
    });
    expect(methods).not.toContain("tools/list");
  });

  it("fails a declared list answered with a result that is not a list", async () => {
    const { check } = await run({ malformed: ["tools/list"] });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "The server declares tools but answered tools/list with a result that is not a list"
    );
  });

  it("sends no request of its own", async () => {
    const { methods } = await run();

    // The run's own listing is the only tools/list on the wire.
    expect(methods.filter((method) => method === "tools/list")).toHaveLength(1);
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s",
    async (version) => {
      const { check } = await run({}, version);

      expect([check.status, check.skipReason]).toEqual([
        "skipped",
        "not-applicable",
      ]);
    }
  );
});
