/**
 * MCPJam's first look at a server decides if a person is sent to sign in, told
 * the server can't be used, or asked to wait. A wrong answer strands them, so
 * every combination a server can send is tried here.
 */
import type { ProbeMcpServerConfig, ProbeMcpServerResult } from "@mcpjam/sdk";
import { expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  BlockedEgressTargetError,
  EgressResolutionError,
} from "../../utils/hosted-egress-guard.js";
import {
  classifyDiscoveryResult,
  probeThroughEgressGuard,
  runDiscoveryPreflight,
} from "../server-connection-discovery.js";

const probe = (
  status: ProbeMcpServerResult["status"],
  oauth: Partial<ProbeMcpServerResult["oauth"]> = {},
  error?: string,
): ProbeMcpServerResult => ({
  url: "https://h.co/mcp",
  protocolVersion: "2025-11-25",
  status,
  transport: { attempts: [] },
  oauth: {
    required: status === "oauth_required",
    optional: false,
    registrationStrategies: [],
    ...oauth,
  },
  ...(error === undefined ? {} : { error }),
});

it("sends people to sign in only where there is somewhere to send them", async () => {
  await checkProperty(
    (draw) => {
      const status = draw.pick([
        "ready",
        "oauth_required",
        "reachable",
        "error",
      ] as const);
      const [header, bearer] = draw.pick([
        [undefined, true],
        ["  ", true],
        ["Bearer", true],
        ['bearer resource_metadata="https://h.co/x"', true],
        ['Basic realm="x", Bearer', true],
        ['Basic realm="x",bearer,Digest', true],
        ['Basic realm="x"', false],
        ['Basic realm="the bearer of this"', false],
        ["Bearerish", false],
        ["Digest", false],
      ] as const);
      const metadata = draw.pick([undefined, "", "https://auth.co/as"]);
      const required = draw.pick([true, false]);
      const error = draw.pick([undefined, "socket hang up"]);
      const outcome = classifyDiscoveryResult(
        probe(
          status,
          {
            required,
            wwwAuthenticate: header,
            authorizationServerMetadataUrl: metadata,
            // The prober fills this in even when it discovered nothing.
            registrationStrategies: draw.pick([["preregistered"], ["dcr"], []]),
          },
          error,
        ),
      );
      draw.note(JSON.stringify({ status, header, metadata, outcome }));
      if (status === "ready" || status === "oauth_required") {
        const method =
          status === "ready"
            ? "none"
            : required && metadata && bearer
              ? "oauth"
              : "unsupported";
        return outcome.kind === "discovered" && outcome.authMethod === method
          ? undefined
          : `an answer is discovered as ${method}`;
      }
      if ("authMethod" in outcome) return "no answer says nothing about auth";
      if (error !== undefined && outcome.detail !== error)
        return "the error is kept";
      if (!outcome.detail) return "there is always a reason";
      if (status === "error") {
        return outcome.kind === "retryable"
          ? undefined
          : "a dead server can be retried";
      }
      return outcome.kind === "terminal" &&
        outcome.errorCode === "NOT_AN_MCP_SERVER"
        ? undefined
        : "a server that does not speak MCP is final";
    },
    { everyCase: true, maxCases: 5_000 },
  );
});

it("never forgets a refusal, whatever the prober does next", async () => {
  const blocked = new BlockedEgressTargetError("this address is not allowed");
  await checkProperty(
    async (draw) => {
      const hops = draw.list(2, () =>
        draw.pick(["answers", "fails", "refused"] as const),
      );
      const end = draw.pick([
        "ready",
        "oauth_required",
        "error",
        "stalls",
        "throws",
        "throws blocked",
        "throws dns",
      ] as const);
      let hop = 0;
      const fetchFn = async () => {
        const did = hops[hop++];
        if (did === "refused") throw blocked;
        if (did === "fails") throw new Error("socket hang up");
        return new Response("{}");
      };
      const probeServer = async (config: ProbeMcpServerConfig) => {
        const heard: string[] = [];
        for (const did of hops) {
          // The real prober keeps going when a request fails.
          await config.fetchFn?.(config.url).then(
            () => heard.push("answers"),
            (error: Error) =>
              heard.push(error === blocked ? "refused" : "fails"),
          );
          if (heard.at(-1) !== did) throw new Error("a fetch lied");
        }
        if (end === "stalls") return new Promise<never>(() => {});
        if (end === "throws") throw new Error("boom");
        if (end === "throws blocked") throw blocked;
        if (end === "throws dns") throw new EgressResolutionError("SERVFAIL");
        return probe(end, {}, end === "error" ? "down" : undefined);
      };
      const guarded = await probeThroughEgressGuard(
        { serverUrl: "https://h.co/mcp" },
        {
          probeServer,
          fetchFn,
          ...(end === "stalls" ? { deadlineMs: 1 } : {}),
        },
      );
      draw.note(`${hops.join(", ")} then ${end}: ${JSON.stringify(guarded)}`);
      const answered = end === "ready" || end === "oauth_required";
      if (hops.includes("refused") || end === "throws blocked") {
        if (guarded.kind !== "refused") return "a refusal is never lost";
        if (guarded.errorCode !== "URL_NOT_ALLOWED") return "it has its code";
        if (guarded.detail !== blocked.message) return "and its own words";
        // What the server itself said is still worth reporting.
        if (guarded.answeredProbe?.status !== (answered ? end : undefined)) {
          return "with the server's answer, when there was one";
        }
        return;
      }
      if (answered || end === "error") {
        return guarded.kind === "probed" && guarded.probe.status === end
          ? undefined
          : "an answer is passed on";
      }
      if (guarded.kind !== "unreachable")
        return "otherwise nothing was learned";
      const words = {
        stalls: "within 1ms",
        throws: "boom",
        "throws dns": "SERVFAIL",
      };
      if (!guarded.detail.includes(words[end])) {
        return "and the reason is given";
      }
    },
    { everyCase: true, maxCases: 1_000 },
  );
});

// PP-447: the outage is reported as "can't sign in", which is final.
it.fails("can be retried when only the sign-in details are down", async () => {
  const outcome = await runDiscoveryPreflight(
    { serverUrl: "https://h.co/mcp" },
    {
      fetchFn: async (input) =>
        new URL(input instanceof Request ? input.url : input).pathname ===
        "/mcp"
          ? new Response(null, {
              status: 401,
              headers: { "WWW-Authenticate": "Bearer" },
            })
          : new Response(null, { status: 503 }),
    },
  );
  expect(outcome.kind).toBe("retryable");
});
