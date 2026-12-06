/**
 * S147 (`modern-input-required-only-on-mrtr-methods`), 2026-07-28
 * basic/patterns/mrtr.mdx:192: only `prompts/get`, `resources/read` and
 * `tools/call` may be answered with `InputRequiredResult`; "Servers **MUST
 * NOT** send `InputRequiredResult` responses on any other client requests."
 */

import { describe, expect, it } from "vitest";
import {
  notApplicableResult,
  passedResult,
} from "../../src/mcp-conformance/checks/helpers.js";
import { withRecordedInputRequiredMethods } from "../../src/mcp-conformance/checks/input-required-methods.js";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import type { ObservedWireMessage } from "../../src/mcp-conformance/wire-observations.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const ID: MCPCheckId = "modern-input-required-only-on-mrtr-methods";
const VERSION = "2026-07-28";

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

/**
 * Run S147 (and `others`) against the dual-era fixture. `rewrite` names the
 * methods whose result is replaced by an `input_required` answer; `status`
 * answers everything with that HTTP status and no JSON-RPC body.
 */
async function run(
  options: {
    rewrite?: string[];
    status?: number;
    unanswered?: string;
    protocolVersion?: string;
    others?: MCPCheckId[];
  } = {}
): Promise<MCPCheckResult> {
  const handler = createFixtureHandler();
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? VERSION,
    checkIds: [ID, ...(options.others ?? [])],
    readinessIds: [],
    checkTimeout: 5_000,
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      if (options.status) {
        return new Response("Authentication required", {
          status: options.status,
        });
      }
      const method = request.headers.get("Mcp-Method") ?? "";
      if (method === options.unanswered) throw new TypeError("fetch failed");
      const response = await handler.fetch(request);
      if (!options.rewrite?.includes(method)) return response;
      const answer = await response.json();
      answer.result = { resultType: "input_required", requestState: "s-1" };
      return Response.json(answer, { headers: response.headers });
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return check;
}

describe("S147: input_required only on prompts/get, resources/read and tools/call", () => {
  it("P1: passes when discovery and the lists answer complete", async () => {
    const check = await run();
    expect([verdict(check), check.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
    expect(check.details?.resultTypes).toMatchObject({
      "server/discover": "complete",
      "tools/list": "complete",
      "prompts/list": "complete",
      "resources/list": "complete",
    });
  });

  it("F1: fails a tools/list answered with input_required", async () => {
    const check = await run({ rewrite: ["tools/list"] });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toBe(
      'The server answered tools/list with resultType "input_required". Only prompts/get, resources/read and tools/call may ask the client for input; every other request must get its result.'
    );
    expect(check.details?.resultTypes).toMatchObject({
      "tools/list": "input_required",
      "prompts/list": "complete",
    });
  });

  it("fails a server/discover answered with input_required", async () => {
    const check = await run({ rewrite: ["server/discover"] });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain("answered server/discover with");
    expect(check.details?.resultTypes).toEqual({
      "server/discover": "input_required",
    });
  });

  it("names every list answered with input_required", async () => {
    const check = await run({ rewrite: ["prompts/list", "resources/list"] });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "answered prompts/list, resources/list with"
    );
  });

  it("fails a request another check sent, read off the wire", async () => {
    const check = await run({
      rewrite: ["resources/templates/list"],
      others: ["modern-cache-hint-coverage"],
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain("resources/templates/list");
  });

  it("W1: could not run behind a login wall", async () => {
    const check = await run({ status: 401 });
    expect(verdict(check)).toBe("could-not-run");
  });

  it("could not run when a list never reached the server", async () => {
    const check = await run({ unanswered: "prompts/list" });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("could not be reached");
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s",
    async (protocolVersion) => {
      const check = await run({ protocolVersion });
      expect(verdict(check)).toBe("not-applicable");
    }
  );
});

describe("S147 on the results the other checks got", () => {
  const meta = {
    id: ID,
    category: "protocol" as const,
    title: ID,
    description: ID,
  };
  const own = () =>
    passedResult(meta, 1, {
      resultTypes: { "server/discover": "complete", "tools/list": "complete" },
    });
  const answer = (
    requestMethod: string,
    resultType: string,
    extra: Partial<ObservedWireMessage> = {}
  ): ObservedWireMessage => ({
    message: { jsonrpc: "2.0", id: 1, result: { resultType } },
    requestMethod,
    id: 1,
    requestProtocolVersion: VERSION,
    origin: `POST ${requestMethod}`,
    ...extra,
  });

  it("passes input_required on tools/call, prompts/get and resources/read", () => {
    const [check] = withRecordedInputRequiredMethods(
      [own()],
      [
        answer("tools/call", "input_required"),
        answer("prompts/get", "input_required"),
        answer("resources/read", "input_required"),
        answer("completion/complete", "complete"),
      ],
      VERSION
    );
    expect(check!.status).toBe("passed");
    expect(check!.details?.resultTypes).toEqual({
      "server/discover": "complete",
      "tools/list": "complete",
      "completion/complete": "complete",
    });
  });

  it("fails input_required on completion/complete and tasks/get", () => {
    const [check] = withRecordedInputRequiredMethods(
      [own()],
      [
        answer("completion/complete", "input_required"),
        answer("tasks/get", "input_required"),
      ],
      VERSION
    );
    expect(check!.status).toBe("failed");
    expect(check!.error?.message).toContain(
      "answered completion/complete, tasks/get with"
    );
  });

  it("leaves a method the check graded itself to its own grade", () => {
    const [check] = withRecordedInputRequiredMethods(
      [own()],
      [answer("tools/list", "input_required")],
      VERSION
    );
    expect(check!.status).toBe("passed");
  });

  it("ignores answers at another version, or not tied to their request", () => {
    const [check] = withRecordedInputRequiredMethods(
      [own()],
      [
        answer("ping", "input_required", {
          requestProtocolVersion: "2025-11-25",
        }),
        answer("ping", "input_required", { unmatchedId: true }),
      ],
      VERSION
    );
    expect(check).toEqual(own());
  });

  it("leaves a check that reached no verdict as it is", () => {
    const skipped = notApplicableResult(meta, "legacy era");
    const [check] = withRecordedInputRequiredMethods(
      [skipped],
      [answer("ping", "input_required")],
      VERSION
    );
    expect(check).toBe(skipped);
  });
});
