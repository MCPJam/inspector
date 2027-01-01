import {
  InsufficientScopeError,
  SdkErrorCode,
  SdkHttpError,
} from "@modelcontextprotocol/client";
import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { negotiationDiagnostics } from "../src/mcp-client-manager/negotiation-diagnostics.js";
import { MCPAuthError } from "../src/mcp-client-manager/errors.js";
import { parseChallengeHeader } from "../src/mcp-client-manager/auth-challenge.js";

const marker = "PRIVATE_SENTINEL";
function http(status: number, header?: string) {
  return new SdkHttpError(SdkErrorCode.ClientHttpAuthentication, marker, {
    status,
    text: marker,
    authChallenge: parseChallengeHeader(header),
  });
}

it("takes only primary evidence, never the fallback, wrapper, error text or a generic code", async () => {
  const cases = [
    [() => http(401), { cause: "auth_required", status: 401 }],
    [
      () => http(401, 'Bearer realm="private"'),
      { cause: "auth_challenge", status: 401 },
    ],
    [
      () => http(401, 'Bearer error="invalid_token"'),
      { cause: "auth_rejected", status: 401 },
    ],
    [() => http(403), { cause: "auth_denied", status: 403 }],
    [
      () => new InsufficientScopeError({ requiredScope: marker }),
      { cause: "auth_challenge", status: 403 },
    ],
    [() => http(408), { cause: "timeout", status: 408 }],
    [() => http(504), { cause: "timeout", status: 504 }],
    [() => http(502), { cause: "http", status: 502 }],
    [() => http(600), { cause: "unknown" }],
    [() => http(404.5), { cause: "unknown" }],
    [() => new DOMException(marker, "AbortError"), { cause: "cancelled" }],
    [() => new DOMException(marker, "TimeoutError"), { cause: "timeout" }],
    [
      () => Object.assign(new Error(marker), { code: "ECONNRESET" }),
      { cause: "network" },
    ],
    [
      () =>
        Object.assign(new Error("401 unauthorized"), {
          code: 401,
          status: 401,
        }),
      { cause: "unknown" },
    ],
    [() => new MCPAuthError(marker, 401), { cause: "unknown" }],
    [() => marker, { cause: "unknown" }],
  ] as const;
  const report = await checkProperty(
    (draw) => {
      const [input, expected] = draw.pick(cases);
      const fallback = draw.pick([401, 403, 405, 503]);
      const wrapped = draw.pick([true, false]);
      const primary = input();
      const error = Object.assign(
        new MCPAuthError(marker, fallback, { cause: http(fallback) }),
        {
          streamableCause: primary,
        }
      );
      expect(
        negotiationDiagnostics(
          wrapped ? new Error(marker, { cause: error }) : error
        ).failure
      ).toEqual(expected);
      draw.saw(expected.cause);
      draw.saw(wrapped ? "wrapped" : "direct");
    },
    { everyCase: true, maxCases: 128, maxMs: 100 }
  );
  expect(report.saw).toEqual({
    wrapped: 64,
    direct: 64,
    auth_required: 8,
    auth_challenge: 16,
    auth_denied: 8,
    auth_rejected: 8,
    timeout: 24,
    http: 8,
    cancelled: 8,
    network: 8,
    unknown: 40,
  });
});

it("keeps an unknown outcome when a diagnostic accessor throws", async () => {
  const result = await checkProperty(
    (draw) => {
      const field = draw.pick(["name", "cause", "data"] as const);
      const broken = draw.pick([true, false]);
      const error =
        field === "data"
          ? http(401)
          : field === "name"
            ? Object.assign(new Error(marker), { name: "AbortError" })
            : new Error(marker, { cause: http(401) });
      if (broken)
        Object.defineProperty(error, field, {
          get() {
            throw new Error(marker);
          },
        });
      expect(negotiationDiagnostics(error).failure).toEqual(
        broken
          ? { cause: "unknown" }
          : field === "name"
            ? { cause: "cancelled" }
            : { cause: "auth_required", status: 401 }
      );
      draw.saw(broken ? "unreadable" : "intact");
    },
    { everyCase: true, maxCases: 6, maxMs: 100 }
  );
  expect(result.saw).toEqual({ unreadable: 3, intact: 3 });
});

it("keeps independent evidence when local error metadata is unreadable", async () => {
  const result = await checkProperty(
    (draw) => {
      const field = draw.pick(["name", "code"] as const);
      const via = draw.pick(["cause", "streamableCause"] as const);
      const mode = draw.pick(["plain", "timeout", "cancelled"] as const);
      const status = draw.pick([401, 403, 429, 504] as const);
      const broken = draw.pick([true, false]);
      const error = new Error(marker);
      Object.defineProperty(error, via, { value: http(status) });
      if (broken)
        Object.defineProperty(error, field, {
          get() {
            throw new Error(marker);
          },
        });
      const controller = new AbortController();
      if (mode === "cancelled") controller.abort(new Error(marker));
      if (mode === "timeout")
        controller.abort(new DOMException(marker, "TimeoutError"));
      const evidence = negotiationDiagnostics(error, controller.signal);
      const causes = {
        401: "auth_required",
        403: "auth_denied",
        429: "http",
        504: "timeout",
      };
      expect(evidence.failure).toEqual(
        mode === "plain" ? { cause: causes[status], status } : { cause: mode }
      );
      expect(JSON.stringify(evidence.failure)).not.toContain(marker);
      draw.saw(mode);
      draw.saw(broken ? "broken" : "intact");
    },
    { everyCase: true, maxCases: 96, maxMs: 1000 }
  );
  expect(result.saw).toEqual({
    plain: 32,
    cancelled: 32,
    timeout: 32,
    broken: 48,
    intact: 48,
  });
});

it("keeps a typed 401 when a nested challenge is unreadable", () => {
  const challenge = new Proxy(
    {},
    {
      getOwnPropertyDescriptor() {
        throw new Error(marker);
      },
    }
  );
  const error = http(401);
  Object.defineProperty(error.data, "authChallenge", { value: challenge });
  expect(negotiationDiagnostics(error).failure).toEqual({
    cause: "auth_required",
    status: 401,
  });
});
