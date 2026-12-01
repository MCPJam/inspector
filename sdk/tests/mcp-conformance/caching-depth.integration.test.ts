import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { readJsonRpcBody, requestId } from "../support/json-rpc-fixture.js";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";

const MODERN = "2026-07-28" as const;
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

interface CacheFixtureOptions {
  /** Per-method hint overrides. `null` drops the field entirely. */
  hints?: Record<string, { ttlMs?: number | null; cacheScope?: unknown }>;
  /** Serve `tools/list` as two pages, with these cacheScope values in order. */
  toolsPageScopes?: unknown[];
  /** Same, for `resources/templates/list`. */
  templatePageScopes?: unknown[];
  /** Answer a read of an unknown resource with `{ contents: [] }`. */
  emptyContentsForMissing?: boolean;
  /** List this one resource template. */
  template?: string;
  /** Answer every `resources/templates/list` page with the same cursor. */
  templatesCursorLoop?: boolean;
  /** Serve these `resources/templates/list` pages in request order. */
  templatePages?: Array<{ templates: string[]; nextCursor?: unknown }>;
  /**
   * Serve `resources/templates/list` pages by the cursor the request sends
   * (`""` for none), so a page is only reached by following its cursor.
   */
  templatePagesByCursor?: Record<
    string,
    { templates: string[]; nextCursor?: string }
  >;
  /** Answer `resources/templates/list` with this JSON-RPC error code. */
  templatesErrorCode?: number;
  /** Answer a read of an unknown resource with one text content. */
  contentsForMissing?: boolean;
  missingResourceStatus?: number;
  missingResourceCode?: number;
  /**
   * Answer these methods with a non-complete `resultType` and NO hints — the
   * shape the extension explicitly excuses from carrying them.
   */
  nonCompleteFor?: string[];
  /**
   * Capabilities to WITHHOLD from `server/discover`. `prompts`, `resources` and
   * `tools` are optional; a server that advertises none of them simply has no
   * such operation to carry hints on.
   */
  withholdCapabilities?: string[];
  /** Answer `resources/list` with an empty array. */
  listNoResources?: boolean;
  /** With `listNoResources`, still send a `nextCursor` on that empty page. */
  emptyPageCursor?: string;
}

const LISTED_RESOURCE = "test://greeting";

/**
 * A hand-rolled 2026 endpoint. The defects under test are what a server puts in
 * its RESULT — a fractional `ttlMs`, a `cacheScope` that is neither value, a
 * page that changes scope mid-walk — none of which a conforming server
 * framework will emit on request.
 */
async function serveCacheFixture(options: CacheFixtureOptions) {
  let templatePagesServed = 0;
  const hintFor = (method: string) => {
    const override = options.hints?.[method];
    const out: Record<string, unknown> = {};
    if (override?.ttlMs !== null) out.ttlMs = override?.ttlMs ?? 60_000;
    if (override && "cacheScope" in override) {
      if (override.cacheScope !== null) out.cacheScope = override.cacheScope;
    } else {
      out.cacheScope = "public";
    }
    return out;
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const parsed = await readJsonRpcBody(req, res);
      if (!parsed) return;
      const id = requestId(parsed);
      const method = parsed.method ?? "";
      const params = parsed.params as
        { uri?: string; cursor?: string } | undefined;
      const send = (payload: unknown, status = 200) =>
        res
          .writeHead(status, { "Content-Type": "application/json" })
          .end(JSON.stringify(payload));
      const ok = (result: Record<string, unknown>) =>
        options.nonCompleteFor?.includes(method)
          ? send({
              jsonrpc: "2.0",
              id,
              // No hints, on purpose: hints are required on COMPLETE results
              // only, so this is a conforming answer.
              result: { resultType: "input_required", ...result },
            })
          : send({
              jsonrpc: "2.0",
              id,
              result: {
                resultType: "complete",
                ...hintFor(method),
                ...result,
              },
            });

      switch (method) {
        case "server/discover": {
          const withheld = new Set(options.withholdCapabilities ?? []);
          const capabilities = Object.fromEntries(
            ["tools", "prompts", "resources"]
              .filter((name) => !withheld.has(name))
              .map((name) => [name, {}])
          );
          return ok({ supportedVersions: [MODERN], capabilities });
        }
        case "tools/list": {
          if (options.toolsPageScopes) {
            const page = params?.cursor === "p2" ? 1 : 0;
            return send({
              jsonrpc: "2.0",
              id,
              result: {
                resultType: "complete",
                tools: [],
                ttlMs: 60_000,
                cacheScope: options.toolsPageScopes[page],
                ...(page === 0 ? { nextCursor: "p2" } : {}),
              },
            });
          }
          return ok({ tools: [] });
        }
        case "prompts/list":
          return ok({ prompts: [] });
        case "resources/list":
          return ok({
            resources: options.listNoResources
              ? []
              : [{ uri: LISTED_RESOURCE, name: "greeting" }],
            ...(options.emptyPageCursor !== undefined
              ? { nextCursor: options.emptyPageCursor }
              : {}),
          });
        case "resources/templates/list": {
          if (options.templatePageScopes) {
            const page = params?.cursor === "t2" ? 1 : 0;
            return send({
              jsonrpc: "2.0",
              id,
              result: {
                resultType: "complete",
                resourceTemplates: [],
                ttlMs: 60_000,
                cacheScope: options.templatePageScopes[page],
                ...(page === 0 ? { nextCursor: "t2" } : {}),
              },
            });
          }
          if (options.templatesCursorLoop) {
            return ok({ resourceTemplates: [], nextCursor: "again" });
          }
          if (options.templatesErrorCode !== undefined) {
            return send({
              jsonrpc: "2.0",
              id,
              error: { code: options.templatesErrorCode, message: "templates" },
            });
          }
          if (options.templatePagesByCursor) {
            const cursor =
              typeof params?.cursor === "string" ? params.cursor : "";
            const page = options.templatePagesByCursor[cursor];
            if (!page) {
              return send({
                jsonrpc: "2.0",
                id,
                error: { code: -32602, message: `Unknown cursor: ${cursor}` },
              });
            }
            return ok({
              resourceTemplates: page.templates.map((uriTemplate) => ({
                uriTemplate,
                name: uriTemplate,
              })),
              ...(page.nextCursor !== undefined
                ? { nextCursor: page.nextCursor }
                : {}),
            });
          }
          if (options.templatePages) {
            const page = options.templatePages[templatePagesServed++];
            return ok({
              resourceTemplates: (page?.templates ?? []).map((uriTemplate) => ({
                uriTemplate,
                name: uriTemplate,
              })),
              ...(page?.nextCursor !== undefined
                ? { nextCursor: page.nextCursor }
                : {}),
            });
          }
          return ok({
            resourceTemplates: options.template
              ? [{ uriTemplate: options.template, name: "template" }]
              : [],
          });
        }
        case "resources/read": {
          const uri = params?.uri ?? "";
          if (uri === LISTED_RESOURCE) {
            return ok({
              contents: [{ uri, mimeType: "text/plain", text: "hello" }],
            });
          }
          if (options.emptyContentsForMissing) {
            return ok({ contents: [] });
          }
          if (options.contentsForMissing) {
            return ok({
              contents: [{ uri, mimeType: "text/plain", text: `from ${uri}` }],
            });
          }
          return send(
            {
              jsonrpc: "2.0",
              id,
              error: {
                code: options.missingResourceCode ?? -32602,
                message: `Resource not found: ${uri}`,
              },
            },
            options.missingResourceStatus ?? 200
          );
        }
        default:
          return send(
            {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Method not found: ${method}` },
            },
            404
          );
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        // `close` only stops new connections; the conformance client leaves
        // keep-alive sockets open, and without this the promise never settles.
        server.closeAllConnections();
        server.close(() => resolve());
      })
  );
  return `http://127.0.0.1:${port}/mcp`;
}

async function run(options: CacheFixtureOptions, checkIds: MCPCheckId[]) {
  const url = await serveCacheFixture(options);
  return await new MCPConformanceTest({
    serverUrl: url,
    protocolVersion: MODERN,
    checkTimeout: 5_000,
    checkIds,
  }).run();
}

function byId(checks: MCPCheckResult[], id: MCPCheckId): MCPCheckResult {
  const found = checks.find((check) => check.id === id);
  if (!found) throw new Error(`check ${id} not found`);
  return found;
}

describe("modern-cache-hint-coverage", () => {
  const ID: MCPCheckId = "modern-cache-hint-coverage";

  it("passes a server that hints on all six cacheable operations", async () => {
    const check = byId((await run({}, [ID])).checks, ID);
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    // Non-vacuity: all six were actually reached, including the two the older
    // check never probed.
    expect(Object.keys(check.details?.cacheHints as object)).toEqual([
      "server/discover",
      "tools/list",
      "prompts/list",
      "resources/list",
      "resources/templates/list",
      "resources/read",
    ]);
  });

  it("passes a server that simply does not implement the optional capabilities", async () => {
    // `prompts` and `resources` are OPTIONAL. A server advertising neither has
    // no `prompts/list` or `resources/*` to carry hints on, so nothing about
    // the caching MUST went unverified — the requirement binds the operations a
    // server supports. Counting them as unprobed forced could-not-run and made
    // a tools-only server look unverified for declining features it never
    // claimed.
    const check = byId(
      (await run({ withholdCapabilities: ["prompts", "resources"] }, [ID]))
        .checks,
      ID
    );
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(Object.keys(check.details?.cacheHints as object)).toEqual([
      "server/discover",
      "tools/list",
    ]);
    // Reported as inapplicable, not as a gap — the distinction is the fix.
    expect(check.details?.unprobed).toEqual([]);
    expect(
      (check.details?.notApplicable as Array<{ method: string }>).map(
        (entry) => entry.method
      )
    ).toEqual([
      "prompts/list",
      "resources/list",
      "resources/templates/list",
      "resources/read",
    ]);
  });

  it("passes a server that advertises resources but lists none", async () => {
    // Templates-only, or resources created at runtime: there is nothing to
    // read, so resources/read is inapplicable rather than an untested gap.
    const check = byId((await run({ listNoResources: true }, [ID])).checks, ID);
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details?.unprobed).toEqual([]);
    expect(
      (check.details?.notApplicable as Array<{ method: string }>).map(
        (entry) => entry.method
      )
    ).toEqual(["resources/read"]);
  });

  it("keeps resources/read a gap when the empty page has a nextCursor", async () => {
    // A later page may hold a resource, so an empty FIRST page is not proof
    // there is nothing to read. An empty-string cursor still counts.
    const check = byId(
      (await run({ listNoResources: true, emptyPageCursor: "" }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("skipped");
    expect(
      (check.details?.unprobed as Array<{ method: string }>).map(
        (entry) => entry.method
      )
    ).toEqual(["resources/read"]);
  });

  it("catches a miss on resources/read, which the older check never probed", async () => {
    const check = byId(
      (await run({ hints: { "resources/read": { ttlMs: null } } }, [ID]))
        .checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("resources/read");
    expect(check.error?.message).toContain("ttlMs");
  });

  it("does not hold a pass hostage to a conforming non-complete answer", async () => {
    // `cacheablePayload` declines a non-complete result because hints do not
    // apply to it — the server is behaving correctly. Counting that alongside
    // "the server sent no result at all" forced could-not-run on an answer the
    // check already knew not to grade.
    const check = byId(
      (await run({ nonCompleteFor: ["resources/read"] }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("passed");
    expect(check.details?.notCacheable).toEqual(["resources/read"]);
    expect(check.details?.unreadable).toBeUndefined();
  });

  it("catches a miss on resources/templates/list", async () => {
    const check = byId(
      (
        await run(
          { hints: { "resources/templates/list": { cacheScope: null } } },
          [ID]
        )
      ).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("resources/templates/list");
  });
});

describe("modern-cache-hint-values-valid", () => {
  const ID: MCPCheckId = "modern-cache-hint-values-valid";

  it("passes integer, non-negative ttlMs with a known cacheScope", async () => {
    const check = byId((await run({}, [ID])).checks, ID);
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails a negative ttlMs", async () => {
    const check = byId(
      (await run({ hints: { "tools/list": { ttlMs: -1 } } }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("negative");
  });

  it("fails a fractional ttlMs", async () => {
    const check = byId(
      (await run({ hints: { "tools/list": { ttlMs: 1.5 } } }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("not an integer");
  });

  it("fails a cacheScope outside the two allowed values", async () => {
    const check = byId(
      (await run({ hints: { "tools/list": { cacheScope: "shared" } } }, [ID]))
        .checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("public | private");
  });

  it("accepts ttlMs: 0, which is legal and only advisable against", async () => {
    // The uselessness of a zero TTL stays on the readiness channel; the schema
    // allows it via `minimum: 0`, so a check must not fail it.
    const check = byId(
      (await run({ hints: { "tools/list": { ttlMs: 0 } } }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("passed");
  });
});

describe("modern-cache-scope-stable-across-pages", () => {
  const ID: MCPCheckId = "modern-cache-scope-stable-across-pages";

  it("walks resources/templates/list, which the three-method list skipped", async () => {
    // `resources/templates/list` paginates (`PaginatedRequestParams`,
    // `nextCursor`) and carries `cacheScope`, so the same-scope-across-pages
    // MUST covers it. The check drove off a hand-kept three-method list that
    // predates this work's six-operation set, so a server could flip scope
    // across template pages and pass.
    const check = byId(
      (await run({ templatePageScopes: ["public", "private"] }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("resources/templates/list");
  });

  it("passes when every page carries the same scope", async () => {
    const check = byId(
      (await run({ toolsPageScopes: ["private", "private"] }, [ID])).checks,
      ID
    );
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails when a later page changes scope", async () => {
    const check = byId(
      (await run({ toolsPageScopes: ["private", "public"] }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("tools/list");
  });

  it("skips rather than passes when nothing paginates", async () => {
    // One page establishes nothing about page-to-page consistency, so a pass
    // would be certifying an observation the run never made.
    const check = byId((await run({}, [ID])).checks, ID);
    expect([check.status, check.skipReason]).toEqual([
      "skipped",
      "not-applicable",
    ]);
  });
});

describe("modern-resource-read-no-empty-contents", () => {
  const ID: MCPCheckId = "modern-resource-read-no-empty-contents";

  it("passes a server that answers a JSON-RPC error", async () => {
    const check = byId((await run({}, [ID])).checks, ID);
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
  });

  it("fails a server that answers an empty contents array", async () => {
    const check = byId(
      (await run({ emptyContentsForMissing: true }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("empty contents array");
  });

  it("is a separate obligation from the -32602 code", async () => {
    // Both checks read the same probe. A server can answer `{ contents: [] }`
    // (no error at all) — which the code check reports separately — so the two
    // must not be collapsed.
    const result = await run({ emptyContentsForMissing: true }, [
      "modern-resource-not-found-invalid-params",
      ID,
    ]);
    expect(
      result.checks.map((check) => [check.id, check.status]).sort()
    ).toEqual([
      ["modern-resource-not-found-invalid-params", "failed"],
      ["modern-resource-read-no-empty-contents", "failed"],
    ]);
  });
});

describe("modern-resource-not-found-invalid-params", () => {
  const ID: MCPCheckId = "modern-resource-not-found-invalid-params";

  it.each([200, 400])("accepts -32602 on HTTP %i", async (status) => {
    const check = byId(
      (await run({ missingResourceStatus: status }, [ID])).checks,
      ID
    );
    expect(check.status).toBe("passed");
    expect(check.details).toMatchObject({
      httpStatus: status,
      jsonRpcCode: -32602,
    });
  });

  it.each([200, 400])(
    "rejects a wrong error code on HTTP %i",
    async (status) => {
      const check = byId(
        (
          await run(
            { missingResourceStatus: status, missingResourceCode: -32002 },
            [ID]
          )
        ).checks,
        ID
      );
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(
        "expected in-band JSON-RPC code -32602"
      );
    }
  );
});

describe("a made-up resource URI a listed template can match", () => {
  const CHECKS: MCPCheckId[] = [
    "modern-resource-not-found-invalid-params",
    "modern-resource-read-no-empty-contents",
  ];
  const verdicts = (checks: MCPCheckResult[]) =>
    CHECKS.map((id) => {
      const check = byId(checks, id);
      return [id, check.status, check.skipReason];
    });

  it("could not run either check when a catch-all template serves the URI", async () => {
    // `{+uri}` matches every URI, so the probe's made-up URI may name a
    // resource that exists: the answer proves nothing about a missing one.
    const result = await run(
      { template: "{+uri}", contentsForMissing: true },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "skipped", "could-not-run"])
    );
    expect(byId(result.checks, CHECKS[0]!).error?.message).toContain("{+uri}");
  });

  it("could not run either check on an empty result through a catch-all", async () => {
    const result = await run(
      { template: "{+uri}", emptyContentsForMissing: true },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "skipped", "could-not-run"])
    );
  });

  it("still grades an error the server answers through a catch-all", async () => {
    // The server itself called the URI missing, so the rule applies.
    const result = await run(
      { template: "{+uri}", missingResourceCode: -32002 },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual([
      ["modern-resource-not-found-invalid-params", "failed", undefined],
      ["modern-resource-read-no-empty-contents", "passed", undefined],
    ]);
  });

  it("matches a template with many adjacent expressions without stalling", async () => {
    // Twenty-five expressions then a slash: the made-up URI has no trailing
    // slash, so it cannot match, and the check grades the read as usual.
    const template = `${Array.from({ length: 25 }, (_, i) => `{v${i}}`).join("")}/`;
    const startedAt = Date.now();
    const result = await run(
      { template, emptyContentsForMissing: true },
      CHECKS
    );
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "failed", undefined])
    );
  });

  it("could not run when the template listing never reached its last page", async () => {
    // A template on an unread page may serve the made-up URI.
    const result = await run(
      { templatesCursorLoop: true, emptyContentsForMissing: true },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "skipped", "could-not-run"])
    );
    expect(byId(result.checks, CHECKS[0]!).error?.message).toContain(
      "could not be read to the end"
    );
  });

  it("reads past a repeated cursor to the last page", async () => {
    // Cursors are opaque and may repeat: the listing ends on the third page
    // with no template that can match, so the empty result is graded.
    const result = await run(
      {
        templatePages: [
          { templates: [], nextCursor: "same" },
          { templates: [], nextCursor: "same" },
          { templates: ["test://items/{id}"] },
        ],
        emptyContentsForMissing: true,
      },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "failed", undefined])
    );
  });

  it.each([
    ["a number", 42],
    ["an object", { page: 2 }],
  ])(
    "could not run when the template page's nextCursor is %s",
    async (_label, nextCursor) => {
      // A cursor that is present but not a string may point to a page that
      // was never read, so the listing is not known to be complete.
      const result = await run(
        {
          templatePages: [{ templates: ["test://items/{id}"], nextCursor }],
          emptyContentsForMissing: true,
        },
        CHECKS
      );
      expect(verdicts(result.checks)).toEqual(
        CHECKS.map((id) => [id, "skipped", "could-not-run"])
      );
    }
  );

  it("ends the listing on a null nextCursor", async () => {
    const result = await run(
      {
        templatePages: [{ templates: ["test://items/{id}"], nextCursor: null }],
        emptyContentsForMissing: true,
      },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "failed", undefined])
    );
  });

  it("finds a catch-all on a later page, also beside a client listing", async () => {
    // `tools-list` makes the run connect a client, whose own template
    // listing reads only the first page.
    const result = await run(
      {
        // Page one answers every request without a cursor; the catch-all is
        // only reached by sending the cursor page one hands out.
        templatePagesByCursor: {
          "": { templates: ["test://items/{id}"], nextCursor: "p2" },
          p2: { templates: ["{+uri}"] },
        },
        emptyContentsForMissing: true,
      },
      [...CHECKS, "tools-list"]
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "skipped", "could-not-run"])
    );
    // Could not run because the catch-all on page two was found, not because
    // the listing was left unread.
    for (const id of CHECKS) {
      expect(byId(result.checks, id).details).toMatchObject({
        matchingTemplate: "{+uri}",
      });
    }
  });

  it("could not run when the first template page is an internal error", async () => {
    const result = await run(
      { templatesErrorCode: -32603, emptyContentsForMissing: true },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "skipped", "could-not-run"])
    );
  });

  it("grades the read when the server has no templates (-32601)", async () => {
    const result = await run(
      { templatesErrorCode: -32601, emptyContentsForMissing: true },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "failed", undefined])
    );
  });

  it("still fails an empty result when the template cannot match the URI", async () => {
    const result = await run(
      { template: "test://items/{id}", emptyContentsForMissing: true },
      CHECKS
    );
    expect(verdicts(result.checks)).toEqual(
      CHECKS.map((id) => [id, "failed", undefined])
    );
  });
});
