/**
 * S147 (`modern-input-required-only-on-mrtr-methods`), 2026-07-28
 * basic/patterns/mrtr.mdx:192: only `prompts/get`, `resources/read` and
 * `tools/call` may be answered with `InputRequiredResult`; "Servers **MUST
 * NOT** send `InputRequiredResult` responses on any other client requests."
 */

import { describe, expect, it } from "vitest";
import {
  blockedResult,
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "../../src/mcp-conformance/checks/helpers.js";
import {
  runInputRequiredMethodsCheck,
  unansweredInputRequiredResult,
  withRecordedInputRequiredMethods,
} from "../../src/mcp-conformance/checks/input-required-methods.js";
import type { RawHttpResult } from "../../src/mcp-conformance/raw-http.js";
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
    /** This method's request hangs until the run's timer aborts it. */
    hang?: string;
    checkTimeout?: number;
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
    checkTimeout: options.checkTimeout ?? 5_000,
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      if (options.status) {
        return new Response("Authentication required", {
          status: options.status,
        });
      }
      const method = request.headers.get("Mcp-Method") ?? "";
      if (method === options.unanswered) throw new TypeError("fetch failed");
      if (method === options.hang) {
        return new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          const abort = () => reject(signal?.reason ?? new Error("aborted"));
          if (signal?.aborted) abort();
          signal?.addEventListener("abort", abort);
        });
      }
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
    expect(check.details?.httpStatus).toBe(401);
  });

  it("could not run when a list never reached the server", async () => {
    const check = await run({ unanswered: "prompts/list" });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain(
      "A request could not reach the server, so its result is unknown"
    );
    // The answers seen before it stay, so a violation the wire shows later
    // can still fail the check.
    expect(check.details?.resultTypes).toEqual({
      "server/discover": "complete",
      "tools/list": "complete",
    });
  });

  it("still fails a violation seen before a list that never reached the server", async () => {
    const check = await run({
      rewrite: ["tools/list"],
      unanswered: "prompts/list",
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain("answered tools/list with");
  });

  it("could not run when a list outlives the check timer", async () => {
    const check = await run({ hang: "prompts/list", checkTimeout: 300 });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("did not answer within");
    expect(check.details).toMatchObject({
      timedOut: true,
      resultTypes: { "server/discover": "complete", "tools/list": "complete" },
    });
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
  const answered = (resultType: string): RawHttpResult =>
    ({
      status: 200,
      bodyText: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { resultType },
      }),
      json: { jsonrpc: "2.0", id: 1, result: { resultType } },
    }) as unknown as RawHttpResult;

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

  it("grades a later answer to a method the check read itself (a page 2, a relist)", () => {
    const [check] = withRecordedInputRequiredMethods(
      [own()],
      [
        answer("tools/list", "complete"),
        answer("tools/list", "input_required"),
      ],
      VERSION
    );
    expect(check!.status).toBe("failed");
    expect(check!.error?.message).toContain("answered tools/list with");
    expect(check!.details?.resultTypes).toMatchObject({
      "tools/list": "complete, input_required",
    });
  });

  it("still passes two complete pages of the same list", () => {
    const [check] = withRecordedInputRequiredMethods(
      [own()],
      [answer("tools/list", "complete"), answer("tools/list", "complete")],
      VERSION
    );
    expect(check).toEqual(own());
  });

  it("states the rule once when its own probes and the wire both fail", () => {
    const ownFail = failedResult(
      meta,
      1,
      'The server answered tools/list with resultType "input_required".',
      { resultTypes: { "tools/list": "input_required" } }
    );
    const [check] = withRecordedInputRequiredMethods(
      [ownFail],
      [answer("completion/complete", "input_required")],
      VERSION
    );
    expect(check!.status).toBe("failed");
    const message = check!.error?.message ?? "";
    expect(message).toContain("answered tools/list, completion/complete with");
    expect(message.split("Only prompts/get").length).toBe(2);
  });

  it("fails a could-not-run when the wire shows a violation, and keeps it otherwise", () => {
    const unanswered = couldNotRunResult(meta, "timed out", {
      resultTypes: { "server/discover": "complete" },
    });
    const [failed] = withRecordedInputRequiredMethods(
      [unanswered],
      [answer("completion/complete", "input_required")],
      VERSION
    );
    expect(failed!.status).toBe("failed");
    expect(failed!.error?.message).toContain(
      "answered completion/complete with"
    );

    const [kept] = withRecordedInputRequiredMethods(
      [unanswered],
      [answer("completion/complete", "complete")],
      VERSION
    );
    expect(kept).toBe(unanswered);
  });

  it("fails a timed-out check on a violation the wire shows, without the timeout marker", () => {
    const timedOut = unansweredInputRequiredResult(
      meta,
      [
        { method: "server/discover", result: answered("complete") },
        { method: "tools/list", result: answered("complete") },
      ],
      0,
      { checkTimeout: 300 }
    );
    expect(verdict(timedOut)).toBe("could-not-run");
    expect(timedOut.details).toMatchObject({ timedOut: true, timeoutMs: 300 });

    const [failed] = withRecordedInputRequiredMethods(
      [timedOut],
      [answer("completion/complete", "input_required")],
      VERSION
    );
    expect(failed!.status).toBe("failed");
    expect(failed!.error?.message).toContain(
      "answered completion/complete with"
    );
    // Only a could-not-run says why it could not run: the inspector tags any
    // check whose details carry `timedOut` as "Timed out".
    expect(failed!.details).toEqual({
      resultTypes: {
        "server/discover": "complete",
        "tools/list": "complete",
        "completion/complete": "input_required",
      },
    });
  });

  it("leaves a check blocked by Server Discover, and a failure from outside the check", () => {
    const blocked = blockedResult(
      meta,
      { id: "modern-server-discover", title: "Server Discover" },
      { resultTypes: {}, httpStatus: 401 }
    );
    const crashed = failedResult(
      meta,
      1,
      "Raw HTTP capture recorded no exchange"
    );
    const wire = [answer("completion/complete", "input_required")];
    expect(withRecordedInputRequiredMethods([blocked], wire, VERSION)[0]).toBe(
      blocked
    );
    expect(withRecordedInputRequiredMethods([crashed], wire, VERSION)[0]).toBe(
      crashed
    );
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

  it("could not run when a list's body was cut off, unless a violation was seen", () => {
    const cutOff = {
      status: 200,
      bodyText: "",
      bodyError: "The operation was aborted",
      sse: [],
    } as unknown as RawHttpResult;

    const unread = runInputRequiredMethodsCheck(
      meta,
      [
        { method: "server/discover", result: answered("complete") },
        { method: "tools/list", result: cutOff },
      ],
      0
    );
    expect(verdict(unread)).toBe("could-not-run");
    expect(unread.error?.message).toContain(
      "The answer to tools/list could not be read in full"
    );
    expect(unread.details?.unreadMethods).toEqual(["tools/list"]);

    const [failed] = withRecordedInputRequiredMethods(
      [unread],
      [answer("completion/complete", "input_required")],
      VERSION
    );
    expect(failed!.status).toBe("failed");
    expect(failed!.details).not.toHaveProperty("unreadMethods");

    const bothUnread = runInputRequiredMethodsCheck(
      meta,
      [
        { method: "server/discover", result: answered("complete") },
        { method: "tools/list", result: cutOff },
        { method: "prompts/list", result: cutOff },
      ],
      0
    );
    expect(bothUnread.error?.message).toContain(
      "The answers to tools/list, prompts/list could not be read in full"
    );
    expect(bothUnread.error?.message).toContain(
      "their resultTypes are unknown"
    );

    const seen = runInputRequiredMethodsCheck(
      meta,
      [
        { method: "server/discover", result: answered("input_required") },
        { method: "tools/list", result: cutOff },
      ],
      0
    );
    expect(verdict(seen)).toBe("failed");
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
