import { describe, expect, it } from "vitest";
import {
  DEFAULT_MCPJAM_APP_ORIGIN,
  PLATFORM_PERMALINK_ROUTES,
  PROJECT_DEEP_LINK_PARAM,
  PlatformPermalinkError,
  buildAppPermalink,
  buildAppPermalinks,
  derivePermalinksFor,
  formatPermalinkLines,
  isPlatformResourceType,
  noPermalink,
  runOperationWithPermalinks,
  withPermalinkEnvelope,
  type PlatformPermalink,
  type PlatformResourceParentRef,
  type PlatformResourceRef,
  type PlatformResourceType,
} from "../permalinks.js";
import { evalIterationRef } from "../operations.js";

const ORIGIN = DEFAULT_MCPJAM_APP_ORIGIN;
const PROJECT = "v977phvmg9dttdemo";

function build(
  resource: PlatformResourceRef,
  appOrigin = ORIGIN
): PlatformPermalink {
  return buildAppPermalink(resource, { appOrigin });
}

/**
 * The parent chain a type's route declares, read off the table the same way
 * the builder reads it, with one placeholder id per level (`p-1`, `p-2`, …).
 */
function parentChainFor(
  type: PlatformResourceType
): PlatformResourceParentRef | undefined {
  const chain: PlatformResourceType[] = [];
  let current = (PLATFORM_PERMALINK_ROUTES[type] as { parent?: string })
    .parent as PlatformResourceType | undefined;
  while (current) {
    chain.push(current);
    current = (PLATFORM_PERMALINK_ROUTES[current] as { parent?: string })
      .parent as PlatformResourceType | undefined;
  }
  return chain.reduceRight<PlatformResourceParentRef | undefined>(
    (parent, ancestorType, index) => ({
      type: ancestorType,
      id: `p-${index + 1}`,
      ...(parent ? { parent } : {}),
    }),
    undefined
  );
}

describe("route mappings", () => {
  it("addresses a project by its own landing screen", () => {
    expect(
      build({ type: "project", id: PROJECT, projectId: PROJECT }).path
    ).toBe(`/servers?project=${PROJECT}`);
  });

  it("addresses a saved server, an environment, and a plugin exactly", () => {
    expect(
      build({ type: "project_server", id: "p170b5c", projectId: PROJECT }).path
    ).toBe(`/servers/p170b5c?project=${PROJECT}`);
    expect(
      build({ type: "project_environment", id: "env_1", projectId: PROJECT })
        .path
    ).toBe(`/environments/env_1?project=${PROJECT}`);
    expect(
      build({ type: "project_plugin", id: "plg_1", projectId: PROJECT }).path
    ).toBe(`/servers/plugins/plg_1?project=${PROJECT}`);
  });

  it("nests an eval case and an eval run under their suite", () => {
    expect(
      build({
        type: "eval_case",
        id: "c_1",
        parent: { type: "eval_suite", id: "s_1" },
        projectId: PROJECT,
      }).path
    ).toBe(`/evaluate/suite/s_1/test/c_1?project=${PROJECT}`);
    expect(
      build({
        type: "eval_run",
        id: "run_1",
        parent: { type: "eval_suite", id: "s_1" },
        projectId: PROJECT,
      }).path
    ).toBe(`/evaluate/suite/s_1/runs/run_1?project=${PROJECT}`);
  });

  it("selects an iteration on its run's page, two levels under the suite", () => {
    // An iteration has no page of its own: the run detail reads
    // `?iteration=` off the query string. So the link is the RUN's path
    // exactly, plus the selector, plus the project — in that order.
    const permalink = build({
      type: "eval_iteration",
      id: "it_1",
      parent: {
        type: "eval_run",
        id: "run_1",
        parent: { type: "eval_suite", id: "s_1" },
      },
      projectId: PROJECT,
    });
    expect(permalink.path).toBe(
      `/evaluate/suite/s_1/runs/run_1?iteration=it_1&project=${PROJECT}`
    );
    expect(permalink.label).toBe("View iteration");
    expect(permalink.resource).toEqual({ type: "eval_iteration", id: "it_1" });
    expect(permalink.projectId).toBe(PROJECT);

    const run = build({
      type: "eval_run",
      id: "run_1",
      parent: { type: "eval_suite", id: "s_1" },
      projectId: PROJECT,
    });
    expect(new URL(permalink.url).pathname).toBe(new URL(run.url).pathname);
  });

  it("the ref builder composes the same chain by hand", () => {
    expect(build(evalIterationRef("it_1", "run_1", "s_1", PROJECT)).path).toBe(
      `/evaluate/suite/s_1/runs/run_1?iteration=it_1&project=${PROJECT}`
    );
    // Without a project the ref carries none, and the builder refuses it the
    // way it refuses every other project-scoped type.
    expect(evalIterationRef("it_1", "run_1", "s_1").projectId).toBeUndefined();
    expect(() => build(evalIterationRef("it_1", "run_1", "s_1"))).toThrow(
      /needs a project id/
    );
  });

  it("sends a grouped launch to the suite's runs lens, not one member run", () => {
    // The non-obvious one: a group has an id of its own but no page of its
    // own, and linking to one member would hide a sibling's failure.
    const permalink = build({
      type: "eval_run_group",
      id: "grp_1",
      parent: { type: "eval_suite", id: "s_1" },
      projectId: PROJECT,
    });
    expect(permalink.path).toBe(
      `/evaluate/suite/s_1?view=runs&project=${PROJECT}`
    );
    expect(permalink.resource).toEqual({ type: "eval_run_group", id: "grp_1" });
  });

  it("selects a session by query, not by path", () => {
    expect(
      build({ type: "chat_session", id: "qh7fem", projectId: PROJECT }).path
    ).toBe(`/sessions?session=qh7fem&project=${PROJECT}`);
  });

  it("has no route for a saved swarm, whose id reads as a run", () => {
    // `/swarms/:swarmId` mounts the WAVE detail, which resolves the id against
    // the project's runs — so a saved swarm definition's id there renders an
    // empty run detail. `journey_run` keeps the route because a wave is what
    // it actually addresses; the two shared a path shape and did not share a
    // meaning.
    expect(isPlatformResourceType("swarm")).toBe(false);
    expect(isPlatformResourceType("journey_run")).toBe(true);
  });

  it("has a route for an eval iteration, reached through its run", () => {
    expect(isPlatformResourceType("eval_iteration")).toBe(true);
  });

  it("has no route for a readiness run, which nothing can address", () => {
    // Deliberately absent, not an oversight. `/conformance?readinessRun=` was
    // in this table and no client code reads that parameter — the readiness
    // section rediscovers the LATEST run for a server. A link carrying it
    // would switch the reader's project and then show them a different run,
    // which is the exact failure the registry exists to prevent, so the
    // readiness operations declare route debt instead.
    expect(isPlatformResourceType("readiness_run")).toBe(false);
  });

  it("addresses a conformance run, a wave and a scenario", () => {
    expect(
      build({ type: "conformance_run", id: "cr_1", projectId: PROJECT }).path
    ).toBe(`/conformance/runs/cr_1?project=${PROJECT}`);
    // A wave/journey run takes the FIRST segment after /swarms/ — the client
    // routes on it, so `/swarms/runs/<id>` would dead-link.
    expect(
      build({ type: "journey_run", id: "jr_1", projectId: PROJECT }).path
    ).toBe(`/swarms/jr_1?project=${PROJECT}`);
    expect(
      build({
        type: "user_testing_scenario",
        id: "sc_1",
        projectId: PROJECT,
      }).path
    ).toBe(`/user-testing/sc_1?project=${PROJECT}`);
  });

  it("leaves an organization unscoped, since it sits above projects", () => {
    const permalink = build({ type: "organization", id: "org_1" });
    expect(permalink.path).toBe("/organizations/org_1");
    expect(permalink.projectId).toBeUndefined();
  });
});

describe("query merging", () => {
  it("keeps a route's own parameters and adds exactly one project", () => {
    const permalink = build({
      type: "eval_run_group",
      id: "grp_1",
      parent: { type: "eval_suite", id: "s_1" },
      projectId: PROJECT,
    });
    const params = new URL(permalink.url).searchParams;
    expect(params.get("view")).toBe("runs");
    expect(params.getAll(PROJECT_DEEP_LINK_PARAM)).toEqual([PROJECT]);
    // One `?`, no orphaned second query string.
    expect(permalink.url.split("?")).toHaveLength(2);
  });

  it("coexists with a route's own id selector", () => {
    for (const [type, key] of [
      ["chat_session", "session"],
      ["eval_iteration", "iteration"],
    ] as const) {
      const params = new URL(
        build({
          type,
          id: "x",
          ...(parentChainFor(type) ? { parent: parentChainFor(type) } : {}),
          projectId: PROJECT,
        }).url
      ).searchParams;
      expect(params.get(key)).toBe("x");
      expect(params.get(PROJECT_DEEP_LINK_PARAM)).toBe(PROJECT);
      expect([...params.keys()].sort()).toEqual([key, "project"].sort());
    }
  });
});

describe("encoding and origin validation", () => {
  it("percent-encodes path segments rather than splicing them in", () => {
    const permalink = build({
      type: "project_server",
      id: "a/b?c#d",
      projectId: PROJECT,
    });
    expect(permalink.path).toBe(`/servers/a%2Fb%3Fc%23d?project=${PROJECT}`);
    expect(new URL(permalink.url).pathname).toBe("/servers/a%2Fb%3Fc%23d");
  });

  it("encodes a project id carrying query metacharacters", () => {
    const permalink = build({
      type: "project",
      id: "p&x=1",
      projectId: "p&x=1",
    });
    expect(new URL(permalink.url).searchParams.get("project")).toBe("p&x=1");
  });

  it("accepts a custom staging origin, port and all", () => {
    const permalink = build(
      { type: "project_server", id: "s1", projectId: PROJECT },
      "http://localhost:3001"
    );
    expect(permalink.url).toBe(
      `http://localhost:3001/servers/s1?project=${PROJECT}`
    );
  });

  it("rejects credentials, path prefixes and non-http schemes", () => {
    const resource: PlatformResourceRef = {
      type: "project",
      id: PROJECT,
      projectId: PROJECT,
    };
    for (const origin of [
      "https://user:pass@app.mcpjam.com",
      "https://app.mcpjam.com/app",
      "ftp://app.mcpjam.com",
      "app.mcpjam.com",
      "https://app.mcpjam.com/?a=1",
    ]) {
      expect(() => build(resource, origin), origin).toThrow(
        PlatformPermalinkError
      );
    }
  });
});

describe("required scope and parents", () => {
  it("refuses to mint a project-scoped link with no project", () => {
    expect(() => build({ type: "project_server", id: "s1" })).toThrow(
      /needs a project id/
    );
  });

  it("refuses an eval case with no suite, and one nested under the wrong type", () => {
    expect(() =>
      build({ type: "eval_case", id: "c_1", projectId: PROJECT })
    ).toThrow(/needs its eval_suite parent/);
    expect(() =>
      build({
        type: "eval_case",
        id: "c_1",
        parent: { type: "chat_session", id: "cs_1" },
        projectId: PROJECT,
      })
    ).toThrow(/nests under eval_suite, not chat_session/);
  });

  it("refuses an iteration whose chain is short, or wrong at either level", () => {
    // Run given, suite missing: the second level is checked, not just the
    // first — otherwise the URL would be `/evaluate/suite/undefined/…`.
    expect(() =>
      build({
        type: "eval_iteration",
        id: "it_1",
        parent: { type: "eval_run", id: "run_1" },
        projectId: PROJECT,
      })
    ).toThrow(/needs its eval_suite parent \(through eval_run\)/);
    expect(() =>
      build({ type: "eval_iteration", id: "it_1", projectId: PROJECT })
    ).toThrow(/needs its eval_run parent;/);
    expect(() =>
      build({
        type: "eval_iteration",
        id: "it_1",
        parent: { type: "eval_suite", id: "s_1" },
        projectId: PROJECT,
      })
    ).toThrow(/nests under eval_run, not eval_suite/);
    expect(() =>
      build({
        type: "eval_iteration",
        id: "it_1",
        parent: {
          type: "eval_run",
          id: "run_1",
          parent: { type: "chat_session", id: "cs_1" },
        },
        projectId: PROJECT,
      })
    ).toThrow(/eval_run permalink nests under eval_suite, not chat_session/);
    expect(() =>
      build({
        type: "eval_iteration",
        id: "it_1",
        parent: {
          type: "eval_run",
          id: "run_1",
          parent: { type: "eval_suite", id: " " },
        },
        projectId: PROJECT,
      })
    ).toThrow(/non-empty eval_suite id/);
  });

  it("refuses a project-scoped iteration with no project, like every other type", () => {
    expect(() =>
      build({
        type: "eval_iteration",
        id: "it_1",
        parent: {
          type: "eval_run",
          id: "run_1",
          parent: { type: "eval_suite", id: "s_1" },
        },
      })
    ).toThrow(/needs a project id/);
  });

  it("refuses an empty id", () => {
    expect(() =>
      build({ type: "project_server", id: "  ", projectId: PROJECT })
    ).toThrow(/non-empty id/);
  });
});

describe("the resolved-scope receipt", () => {
  it("fills a ref's project from the receipt, and never overrides its own", () => {
    const permalinks = buildAppPermalinks(
      [
        { type: "project_server", id: "s1" },
        { type: "project", id: "other", projectId: "other" },
      ],
      { appOrigin: ORIGIN, resolvedScope: { projectId: PROJECT } }
    );
    expect(permalinks[0]!.projectId).toBe(PROJECT);
    expect(permalinks[1]!.projectId).toBe("other");
  });
});

describe("the route registry is the type list", () => {
  it("every declared resource type has exactly one route", () => {
    const types = Object.keys(PLATFORM_PERMALINK_ROUTES);
    expect(new Set(types).size).toBe(types.length);
    for (const type of types) {
      expect(isPlatformResourceType(type)).toBe(true);
    }
    expect(isPlatformResourceType("not_a_resource")).toBe(false);
  });

  it("every project-scoped route mints exactly one project parameter", () => {
    for (const type of Object.keys(
      PLATFORM_PERMALINK_ROUTES
    ) as PlatformResourceType[]) {
      const route = PLATFORM_PERMALINK_ROUTES[type] as {
        parent?: string;
        projectScoped?: boolean;
      };
      const parent = parentChainFor(type);
      const permalink = build({
        type,
        id: "id-1",
        ...(parent ? { parent } : {}),
        projectId: PROJECT,
      });
      const params = new URL(permalink.url).searchParams;
      expect(params.getAll("project"), type).toEqual(
        route.projectScoped === false ? [] : [PROJECT]
      );
      expect(permalink.label.length, type).toBeGreaterThan(0);
    }
  });

  it("every ancestor segment is backed by a declared parent at that depth", () => {
    // `:grandparent` in a route whose parent has no parent would encode
    // `undefined` into the path. Caught in the table, not by a recipient.
    const depthOf = { ":parent": 1, ":grandparent": 2 } as const;
    for (const type of Object.keys(
      PLATFORM_PERMALINK_ROUTES
    ) as PlatformResourceType[]) {
      const route = PLATFORM_PERMALINK_ROUTES[type] as {
        segments: readonly string[];
      };
      let depth = 0;
      for (let p = parentChainFor(type); p; p = p.parent) depth += 1;
      for (const segment of route.segments) {
        const needed = depthOf[segment as keyof typeof depthOf];
        if (needed === undefined) continue;
        expect(depth, `${type} uses ${segment}`).toBeGreaterThanOrEqual(needed);
      }
    }
  });

  it("builds every pre-existing type's URL exactly as before the chain", () => {
    // The chain walk replaced the single-parent branch. Pin the URL each
    // pre-existing type minted under the old code, so a regression in parent
    // handling shows up as a changed string, not as a subtly different path.
    const expected: Record<
      Exclude<PlatformResourceType, "eval_iteration">,
      string
    > = {
      directory_submission: `/readiness?submission=id-1&project=${PROJECT}`,
      project: `/servers?project=${PROJECT}`,
      project_server: `/servers/id-1?project=${PROJECT}`,
      project_environment: `/environments/id-1?project=${PROJECT}`,
      project_plugin: `/servers/plugins/id-1?project=${PROJECT}`,
      host: `/hosts/id-1?project=${PROJECT}`,
      eval_suite: `/evaluate/suite/id-1?project=${PROJECT}`,
      eval_case: `/evaluate/suite/p-1/test/id-1?project=${PROJECT}`,
      preview_approval: `/evaluate/preview?tab=benchmarks&approval=id-1&project=${PROJECT}`,
      preview_climb: `/evaluate/preview?tab=experiments&climb=id-1&project=${PROJECT}`,
      eval_run: `/evaluate/suite/p-1/runs/id-1?project=${PROJECT}`,
      eval_run_group: `/evaluate/suite/p-1?view=runs&project=${PROJECT}`,
      chat_session: `/sessions?session=id-1&project=${PROJECT}`,
      playground_conversation: `/playground?conversation=id-1&project=${PROJECT}`,
      conformance_run: `/conformance/runs/id-1?project=${PROJECT}`,
      evaluation_report: `/reports/id-1?project=${PROJECT}`,
      goal_run: `/swarms/id-1?project=${PROJECT}`,
      study: `/user-testing/id-1?project=${PROJECT}`,
      // The pre-rename keys, resolving to the SAME paths. A permalink minted
      // before the rename has to keep working, and both are in the table for
      // exactly that reason.
      journey_run: `/swarms/id-1?project=${PROJECT}`,
      user_testing_scenario: `/user-testing/id-1?project=${PROJECT}`,
      organization: "/organizations/id-1",
    };
    for (const [type, path] of Object.entries(expected) as Array<
      [PlatformResourceType, string]
    >) {
      const parent = parentChainFor(type);
      expect(
        build({
          type,
          id: "id-1",
          ...(parent ? { parent } : {}),
          projectId: PROJECT,
        }).path,
        type
      ).toBe(path);
    }
    // And the table gained exactly the one type this pins nothing for.
    expect(
      Object.keys(PLATFORM_PERMALINK_ROUTES).filter((t) => !(t in expected))
    ).toEqual(["eval_iteration"]);
  });
});

describe("policy application", () => {
  const operation = {
    name: "list_project_servers",
    permalink: {
      kind: "derive" as const,
      resources: (result: { items: Array<{ id: string }> }) =>
        result.items.map((item) => ({
          type: "project_server" as const,
          id: item.id,
        })),
    },
    async execute(
      _input: Record<string, never>,
      context: {
        onScopeResolved?: (scope: { projectId: string }) => void;
      }
    ) {
      context.onScopeResolved?.({ projectId: PROJECT });
      return { items: [{ id: "s1" }, { id: "s2" }] };
    },
  };

  it("derives one permalink per row, scoped by the receipt", async () => {
    const { result, permalinks } = await runOperationWithPermalinks(
      operation,
      {},
      {},
      { appOrigin: ORIGIN }
    );
    expect(result.items).toHaveLength(2);
    expect(permalinks.map((p) => p.url)).toEqual([
      `${ORIGIN}/servers/s1?project=${PROJECT}`,
      `${ORIGIN}/servers/s2?project=${PROJECT}`,
    ]);
    expect(permalinks[0]!.resource).toEqual({
      type: "project_server",
      id: "s1",
    });
  });

  it("still calls a caller's own onScopeResolved", async () => {
    const seen: Array<{ projectId: string }> = [];
    await runOperationWithPermalinks(
      operation,
      {},
      { onScopeResolved: (scope) => seen.push(scope) },
      { appOrigin: ORIGIN }
    );
    expect(seen).toEqual([{ projectId: PROJECT }]);
  });

  it("drops one unaddressable row without dropping its siblings", () => {
    const errors: unknown[] = [];
    const permalinks = derivePermalinksFor(
      {
        name: "mixed",
        permalink: {
          kind: "derive",
          resources: () => [
            { type: "project_server", id: "s1", projectId: PROJECT },
            // No project: cannot be scoped, must not take `s1` down with it.
            { type: "project_server", id: "s2" },
          ],
        },
        execute: async () => ({}),
      },
      {},
      {},
      { appOrigin: ORIGIN },
      (error) => errors.push(error)
    );
    expect(permalinks).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it("drops a response permalink that is not an absolute http(s) URL", () => {
    // `PlatformSessionLink` only promises a string, and the backend mints
    // these — so a relative or `javascript:` url would otherwise be rendered
    // verbatim into a tool result for a model to pass on as openable.
    const errors: unknown[] = [];
    const permalinks = derivePermalinksFor(
      {
        name: "search_sessions",
        permalink: {
          kind: "response",
          permalinks: () => [
            {
              path: "/sessions?session=ok",
              url: `${ORIGIN}/sessions?session=ok`,
              label: "Open session",
              resource: { type: "chat_session" as const, id: "ok" },
            },
            {
              path: "/sessions?session=relative",
              url: "/sessions?session=relative",
              label: "Open session",
              resource: { type: "chat_session" as const, id: "relative" },
            },
            {
              path: "/sessions?session=script",
              url: "javascript:alert(1)",
              label: "Open session",
              resource: { type: "chat_session" as const, id: "script" },
            },
          ],
        },
        execute: async () => ({}),
      },
      {},
      {},
      { appOrigin: ORIGIN },
      (error) => errors.push(error)
    );
    expect(permalinks.map((permalink) => permalink.resource.id)).toEqual([
      "ok",
    ]);
    expect(errors).toHaveLength(2);
  });

  it("returns nothing for a `none` policy without calling anything", () => {
    expect(
      derivePermalinksFor(
        {
          name: "cancel_eval_run",
          permalink: noPermalink("mutation-only"),
          execute: async () => ({}),
        },
        {},
        {},
        { appOrigin: ORIGIN }
      )
    ).toEqual([]);
  });
});

describe("the adapter envelope", () => {
  it("spreads an object result and nests a non-object one", () => {
    const permalinks = [build({ type: "organization", id: "o1" })];
    expect(withPermalinkEnvelope({ id: "x" }, permalinks)).toEqual({
      id: "x",
      permalinks,
    });
    expect(withPermalinkEnvelope([1, 2], permalinks)).toEqual({
      result: [1, 2],
      permalinks,
    });
    expect(withPermalinkEnvelope("done", permalinks)).toEqual({
      result: "done",
      permalinks,
    });
  });

  it("caps the text fallback and says how much it withheld", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      build({ type: "project_server", id: `s${index}`, projectId: PROJECT })
    );
    const text = formatPermalinkLines(many, { limit: 3 });
    expect(text.split("\n")).toHaveLength(4);
    expect(text).toContain("…and 9 more");
    expect(text.startsWith("Open server: ")).toBe(true);
  });
});

describe("the receipt covers a result that stops carrying its project", () => {
  it("still mints a scoped link when `result.project` is gone", async () => {
    // Not hypothetical: the approval path executes an operation and derives
    // the link from whatever it returned. A policy that read `result.project`
    // and found nothing used to produce no link at all, silently, on the one
    // path where a human is waiting to be told where their approved action
    // went. The receipt is what the operation itself reported.
    const operation = {
      name: "run_eval_suite",
      permalink: {
        kind: "derive" as const,
        resources: (result: { project?: { id: string }; runId: string }) => [
          {
            type: "eval_run" as const,
            id: result.runId,
            parent: { type: "eval_suite" as const, id: "s_1" },
            projectId: result.project?.id,
          },
        ],
      },
      async execute(
        _input: Record<string, never>,
        context: { onScopeResolved?: (scope: { projectId: string }) => void }
      ) {
        context.onScopeResolved?.({ projectId: PROJECT });
        return { runId: "run_1" };
      },
    };

    const { permalinks } = await runOperationWithPermalinks(
      operation,
      {},
      {},
      { appOrigin: ORIGIN }
    );
    expect(permalinks[0]!.url).toBe(
      `${ORIGIN}/evaluate/suite/s_1/runs/run_1?project=${PROJECT}`
    );
  });
});

describe("Preview decision links", () => {
  const run: PlatformResourceRef = {
    type: "eval_run",
    id: "run",
    projectId: PROJECT,
    parent: { type: "eval_suite", id: "suite" },
  };

  it("opens the run’s Review before a finding exists", () => {
    expect(build({ ...run, review: {} }).path).toBe(
      `/evaluate/suite/suite/runs/run?view=review&previewTab=benchmarks&benchmark=suite&project=${PROJECT}`
    );
    expect(() => build({ ...run, review: { decidedAt: 1 } })).toThrow(
      PlatformPermalinkError
    );
  });

  it("selects the finding without turning its ID into query parameters", () => {
    const findingId = "item&project=other";
    const pending = build({ ...run, review: { findingId } });
    expect(pending.path).toBe(
      `/evaluate/suite/suite/runs/run?view=review&previewTab=benchmarks&benchmark=suite&findingId=item%26project%3Dother&project=${PROJECT}`
    );
    const accepted = build({ ...run, review: { findingId, decidedAt: 1234 } });
    expect(accepted.path).toBe(
      pending.path.replace("&project=", "&decidedAt=1234&project=")
    );
    expect(accepted.resource).toEqual({ type: "eval_run", id: "run" });
  });

  it("rejects missing findings and invalid decision times", () => {
    expect(() => build({ ...run, review: { findingId: " " } })).toThrow(
      PlatformPermalinkError
    );
    expect(() =>
      build({ ...run, review: { findingId: "id", decidedAt: NaN } })
    ).toThrow(PlatformPermalinkError);
  });
});

it("keeps a spending request in its project without an approval action", () => {
  const request = { type: "preview_approval", id: "a&approve=true" } as const;
  const link = build({ ...request, projectId: PROJECT });
  expect(link.path).toBe(
    `/evaluate/preview?tab=benchmarks&approval=a%26approve%3Dtrue&project=${PROJECT}`
  );
  expect(() => build(request)).toThrow(PlatformPermalinkError);
});
