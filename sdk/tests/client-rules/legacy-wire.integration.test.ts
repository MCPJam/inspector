/**
 * Client rules for the 2025 (legacy) wire, proven on what MCPJam actually sends.
 *
 * Every legacy-era conformance check runs once, pinned to 2025-11-25, against
 * the stateful mock server (real sessions, real localhost port). The server
 * records each request, tagged with the check that sent it, and each rule is
 * then judged per check. Both client stacks are covered this way: the official
 * client the client-backed checks connect with, and the hand-built raw probes
 * of the protocol, transport and security checks.
 *
 * Each test checks exactly what its rule says and fails if any check breaks it.
 */

import { beforeAll, describe, expect, it } from "vitest";
import {
  CHECK_ERAS,
  MCP_CHECK_IDS,
  MCP_LOG_LEVELS,
} from "../../src/mcp-conformance/index.js";
import {
  MCP_PROTOCOL_VERSIONS,
  isStatelessProtocolVersion,
} from "../../src/mcp-client-manager/mcp-protocol-version.js";
import {
  buildFetchCorpus,
  buildLegacyCorpus,
  exercised,
  expectNoViolations,
  isRpcRequest,
  judgeOneMessage,
  mayRule,
  rpcMethodOf,
  rpcOf,
  ruleTest,
  violationsByCheck,
  type FetchCorpus,
  type LegacyCorpus,
  type WireRequest,
  type WireSession,
} from "./harness.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const LEGACY_CHECKS: string[] = MCP_CHECK_IDS.filter((id) =>
  CHECK_ERAS[id].includes("legacy")
);

const LATEST_LEGACY_VERSION = [...MCP_PROTOCOL_VERSIONS]
  .filter((version) => !isStatelessProtocolVersion(version))
  .sort()
  .at(-1)!;

let corpus: LegacyCorpus;

beforeAll(async () => {
  corpus = await buildLegacyCorpus(LEGACY_CHECKS, {
    protocolVersion: "2025-11-25",
  });
}, 180_000);

/** C003: the session sent notifications/initialized, as a notification (no id). */
function judgeInitializedSent(session: WireSession): string | undefined {
  const initialized = session.requests.filter(
    (request) => rpcMethodOf(request) === "notifications/initialized"
  );
  if (initialized.length === 0) return "never sent notifications/initialized";
  return initialized.some((request) => !rpcOf(request)!.hasId)
    ? undefined
    : "sent notifications/initialized as a request (with an id)";
}

/** C023: the request carries an MCP-Protocol-Version header. */
function judgeVersionHeaderSent(request: WireRequest): string | undefined {
  return request.headers["mcp-protocol-version"]
    ? undefined
    : `${request.httpMethod} ${rpcMethodOf(request) ?? ""} had no MCP-Protocol-Version`.trim();
}

function acceptList(request: WireRequest): string[] {
  return (request.headers.accept ?? "")
    .split(",")
    .map((part) => part.split(";")[0]!.trim().toLowerCase());
}

/**
 * Every request after initialize. In a pinned legacy run nothing goes before
 * initialize (C001), so that is every request that is not an initialize, with
 * or without a session id.
 */
function requestsAfterInitialize(
  requests: readonly WireRequest[]
): WireRequest[] {
  return requests.filter((request) => rpcMethodOf(request) !== "initialize");
}

// Every rule here binds the client as a whole, so it is judged on EVERY legacy
// check, not only the checks the rules page maps to it: the page lists the
// checks it saw demonstrate a rule, and a check it left out can still break it.
describe("legacy wire corpus (2025-11-25, stateful mock server)", () => {
  it("(control) every legacy check but the wire-schema one sent traffic, and the judges can fail", () => {
    // A check that skips (one that needs a setting this corpus does not give,
    // like a progress tool) may send nothing; every other check must.
    for (const check of LEGACY_CHECKS) {
      if (corpus.runs.get(check)?.check?.status === "skipped") continue;
      expect(
        corpus.requests.some((request) => request.check === check),
        check
      ).toBe(true);
    }
    const sample = corpus.requests[0]!;
    expect(
      judgeInitializedSent({
        id: "s",
        check: "x",
        initialize: sample,
        requests: [],
      })
    ).toBe("never sent notifications/initialized");
    expect(judgeVersionHeaderSent({ ...sample, headers: {} })).toMatch(
      /no MCP-Protocol-Version/
    );
    const asRequest = {
      ...sample,
      body: {
        jsonrpc: "2.0",
        id: "fresh-id",
        method: "notifications/initialized",
      },
    };
    expect(
      judgeInitializedSent({
        id: "s",
        check: "x",
        initialize: sample,
        requests: [asRequest],
      })
    ).toMatch(/as a request/);
    expect(judgeOneMessage({ ...sample, body: undefined }, true)).toBe(
      "sent no JSON-RPC message"
    );
    expect(judgeOneMessage({ ...sample, body: "{}" }, true)).toMatch(/^sent /);
    expect(judgeOneMessage({ ...sample, body: [] }, true)).toMatch(/batch/);
    // A response is one message on 2025-11-25, but not on 2026-07-28.
    const response = {
      ...sample,
      body: { jsonrpc: "2.0", id: 1, result: {} },
    };
    expect(judgeOneMessage(response, true)).toBeUndefined();
    expect(judgeOneMessage(response, false)).toBe("sent a JSON-RPC response");
    const both = {
      ...sample,
      body: {
        jsonrpc: "2.0",
        id: 1,
        result: {},
        error: { code: -32603, message: "x" },
      },
    };
    expect(judgeOneMessage(both, true)).toMatch(/both result and error/);
  });

  ruleTest(
    "C001",
    "nothing is sent before the initialize that opens a connection",
    () => {
      // A request without a session id belongs to no connection yet, so it
      // must be the initialize that opens one.
      expectNoViolations(
        violationsByCheck(
          corpus.requests.filter(
            (request) => !request.headers["mcp-session-id"]
          ),
          (request) =>
            rpcMethodOf(request) === "initialize"
              ? undefined
              : `${request.httpMethod} ${rpcMethodOf(request) ?? "(no JSON-RPC)"} before any initialize`
        )
      );
    }
  );

  ruleTest(
    "C002",
    "every initialize declares the client's capabilities",
    (context) => {
      const initializes = corpus.requests.filter(
        (request) => rpcMethodOf(request) === "initialize"
      );
      exercised(context, initializes.length > 0, "no initialize was sent");
      expectNoViolations(
        violationsByCheck(initializes, (request) => {
          const capabilities = rpcOf(request)?.params?.capabilities;
          return capabilities &&
            typeof capabilities === "object" &&
            !Array.isArray(capabilities)
            ? undefined
            : `params.capabilities was ${JSON.stringify(capabilities)}`;
        })
      );
    }
  );

  ruleTest(
    "C003",
    "every session a good initialize opened sends notifications/initialized",
    (context) => {
      exercised(context, corpus.sessions.length > 0, "no session was opened");
      expectNoViolations(
        violationsByCheck(corpus.sessions, judgeInitializedSent)
      );
    }
  );

  ruleTest(
    "C006",
    "every logging/setLevel is a request whose level is one of the spec's levels",
    (context) => {
      const setLevels = corpus.requests.filter(
        (request) => rpcMethodOf(request) === "logging/setLevel"
      );
      exercised(context, setLevels.length > 0, "no logging/setLevel was sent");
      expectNoViolations(
        violationsByCheck(setLevels, (request) => {
          const rpc = rpcOf(request)!;
          if (!rpc.hasId) return "sent as a notification (no id)";
          return (MCP_LOG_LEVELS as readonly unknown[]).includes(
            rpc.params?.level
          )
            ? undefined
            : `params.level was ${JSON.stringify(rpc.params?.level)}`;
        })
      );
    }
  );

  mayRule(
    "C007",
    "MCPJam does send logging/setLevel (the logging check, and the client on connect); the request's form is C006"
  );

  ruleTest(
    "C009",
    "completion/complete names what it completes with a prompt or resource reference",
    (context) => {
      const completions = corpus.requests.filter(
        (request) => rpcMethodOf(request) === "completion/complete"
      );
      exercised(
        context,
        completions.length > 0,
        "no completion/complete was sent"
      );
      expectNoViolations(
        violationsByCheck(completions, (request) => {
          const ref = rpcOf(request)?.params?.ref as
            Record<string, unknown> | undefined;
          return (ref?.type === "ref/prompt" && typeof ref.name === "string") ||
            (ref?.type === "ref/resource" && typeof ref.uri === "string")
            ? undefined
            : `ref ${JSON.stringify(ref)}`;
        })
      );
    }
  );

  // The mock server offers prompts and resources, so these checks must list
  // them; whether the check then passes is about the server, not this rule.
  ruleTest("C018", "the prompts check lists prompts with prompts/list", () => {
    expect(
      corpus.requests.some(
        (request) =>
          request.check === "prompts-list" &&
          rpcMethodOf(request) === "prompts/list"
      )
    ).toBe(true);
  });

  ruleTest(
    "C021",
    "the resources check lists resources with resources/list",
    () => {
      expect(
        corpus.requests.some(
          (request) =>
            request.check === "resources-list" &&
            rpcMethodOf(request) === "resources/list"
        )
      ).toBe(true);
    }
  );

  ruleTest("C022", "every request id is a string or an integer", () => {
    expectNoViolations(
      violationsByCheck(corpus.requests.filter(isRpcRequest), (request) => {
        const id = rpcOf(request)!.id;
        return typeof id === "string" || Number.isInteger(id)
          ? undefined
          : `${rpcMethodOf(request)} had id ${JSON.stringify(id)}`;
      })
    );
  });

  ruleTest("C064", "no request id is null", () => {
    expectNoViolations(
      violationsByCheck(
        corpus.requests.filter(
          (request) => rpcOf(request)?.method !== undefined
        ),
        (request) => {
          const rpc = rpcOf(request)!;
          return rpc.hasId && rpc.id === null
            ? `${rpc.method} had id null`
            : undefined;
        }
      )
    );
  });

  ruleTest("C065", "no request id repeats within a session", () => {
    expectNoViolations(
      violationsByCheck(corpus.sessions, (session) => {
        const seen = new Set<string>();
        for (const request of [session.initialize, ...session.requests]) {
          if (!isRpcRequest(request)) continue;
          const key = JSON.stringify(rpcOf(request)!.id);
          if (seen.has(key))
            return `id ${key} sent twice (${rpcMethodOf(request)})`;
          seen.add(key);
        }
        return undefined;
      })
    );
  });

  ruleTest(
    "C023",
    "every request after initialize carries an MCP-Protocol-Version header",
    () => {
      // The MUST is the header itself; that its value is the negotiated
      // version is a separate SHOULD.
      expectNoViolations(
        violationsByCheck(
          requestsAfterInitialize(corpus.requests),
          judgeVersionHeaderSent
        )
      );
    }
  );

  ruleTest(
    "C024",
    "every JSON-RPC message goes by POST to the MCP endpoint",
    () => {
      expectNoViolations(
        violationsByCheck(
          corpus.requests.filter((request) => rpcOf(request) !== undefined),
          // The raw target: /mcp?x=1 is not the endpoint the client was given.
          (request) =>
            request.httpMethod === "POST" && request.target === "/mcp"
              ? undefined
              : `${request.httpMethod} ${request.target}`
        )
      );
    }
  );

  ruleTest(
    "C025",
    "every POST accepts both application/json and text/event-stream",
    () => {
      expectNoViolations(
        violationsByCheck(
          corpus.requests.filter((request) => request.httpMethod === "POST"),
          (request) => {
            const accepted = acceptList(request);
            return accepted.includes("application/json") &&
              accepted.includes("text/event-stream")
              ? undefined
              : `${rpcMethodOf(request)} had Accept ${JSON.stringify(request.headers.accept)}`;
          }
        )
      );
    }
  );

  ruleTest(
    "C026",
    "every request after initialize carries a session id the server issued",
    () => {
      const issued = new Set(
        corpus.requests.flatMap((request) =>
          request.mintedSessionId ? [request.mintedSessionId] : []
        )
      );
      expectNoViolations(
        violationsByCheck(
          corpus.requests.filter(
            (request) => rpcMethodOf(request) !== "initialize"
          ),
          (request) => {
            const session = request.headers["mcp-session-id"];
            if (!session) {
              return `${request.httpMethod} ${rpcMethodOf(request) ?? ""} had no Mcp-Session-Id`.trim();
            }
            return issued.has(session)
              ? undefined
              : `unknown session ${session}`;
          }
        )
      );
    }
  );

  mayRule(
    "C027",
    "MCPJam does: the functional-streams check keeps three POST answers open as SSE streams at once"
  );

  ruleTest(
    "C028",
    "the client gets its answers from a server that answers over SSE (this corpus)",
    (context) => {
      exercised(
        context,
        corpus.requests.some((request) =>
          request.responseContentType?.startsWith("text/event-stream")
        ),
        "the server answered nothing over SSE"
      );
      for (const check of [
        "server-initialize",
        "ping",
        "tools-list",
        "prompts-list",
      ]) {
        expect(corpus.runs.get(check)?.check?.status, check).toBe("passed");
      }
    }
  );

  ruleTest(
    "C029",
    "every POST carries exactly one JSON-RPC request, notification or response",
    () => {
      expectNoViolations(
        violationsByCheck(
          corpus.requests.filter((request) => request.httpMethod === "POST"),
          (request) => judgeOneMessage(request, true)
        )
      );
    }
  );

  mayRule(
    "C030",
    "MCPJam does: the GET-stream check and the official client open an SSE stream with GET; its Accept header is C031"
  );

  ruleTest("C031", "every GET accepts text/event-stream", (context) => {
    const gets = corpus.requests.filter(
      (request) => request.httpMethod === "GET"
    );
    exercised(context, gets.length > 0, "no GET was sent");
    expectNoViolations(
      violationsByCheck(gets, (request) =>
        acceptList(request).includes("text/event-stream")
          ? undefined
          : `GET had Accept ${JSON.stringify(request.headers.accept)}`
      )
    );
  });

  mayRule(
    "C032",
    "MCPJam does: the GET-stream check closes the stream it opened once it has the headers"
  );
});

describe("legacy wire, other revisions and modes", () => {
  let older: LegacyCorpus;
  let auto: LegacyCorpus;
  let json: FetchCorpus;

  beforeAll(async () => {
    const sample = [
      "server-initialize",
      "tools-list",
      "protocol-invalid-method-error",
      "notification-post-accepted",
      "get-stream-or-405",
    ];
    older = await buildLegacyCorpus(sample, { protocolVersion: "2025-06-18" });
    auto = await buildLegacyCorpus([
      "server-initialize",
      "protocol-invalid-method-error",
    ]);
    json = await buildFetchCorpus(
      ["server-initialize", "ping", "tools-list", "prompts-list"],
      createFixtureHandler(),
      { protocolVersion: "2025-11-25" }
    );
  }, 120_000);

  ruleTest(
    "C023",
    "on 2025-06-18 too, every request after initialize carries an MCP-Protocol-Version header",
    (context) => {
      const requests = requestsAfterInitialize(older.requests);
      exercised(
        context,
        requests.length > 0,
        "no request followed an initialize"
      );
      expectNoViolations(violationsByCheck(requests, judgeVersionHeaderSent));
    }
  );

  ruleTest(
    "C029",
    "on 2025-06-18 too, every POST carries one JSON-RPC message",
    () => {
      expectNoViolations(
        violationsByCheck(
          older.requests.filter((request) => request.httpMethod === "POST"),
          (request) => judgeOneMessage(request, true)
        )
      );
    }
  );

  ruleTest(
    "C068",
    "an unpinned run proposes the latest legacy version in initialize",
    (context) => {
      const initializes = auto.requests.filter(
        (request) => rpcMethodOf(request) === "initialize"
      );
      exercised(context, initializes.length > 0, "no initialize was sent");
      expectNoViolations(
        violationsByCheck(initializes, (request) => {
          const proposed = rpcOf(request)?.params?.protocolVersion;
          return proposed === LATEST_LEGACY_VERSION
            ? undefined
            : `proposed ${JSON.stringify(proposed)}, latest is ${LATEST_LEGACY_VERSION}`;
        })
      );
    }
  );

  ruleTest(
    "C028",
    "the client also gets its answers from a server that answers with a single JSON object",
    (context) => {
      exercised(
        context,
        json.requests.some((request) =>
          request.responseContentType?.startsWith("application/json")
        ),
        "the server answered nothing as a single JSON object"
      );
      for (const [check, run] of json.runs) {
        expect(run.check?.status, check).toBe("passed");
      }
    }
  );
});
