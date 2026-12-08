// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  buildDeploymentNotification,
  fetchDeploymentNotification,
  postSlackNotification,
} from "../../../.github/scripts/report-production-deploy-outcome.mjs";

const repository = "MCPJam/inspector";
const serverUrl = "https://github.com";
const apiUrl = "https://api.github.com";
const listenerWorkflow = parse(
  readFileSync(
    new URL(
      "../../../.github/workflows/report-production-deploy-outcomes.yml",
      import.meta.url,
    ),
    "utf8",
  ),
);

const workflowCases = [
  {
    name: "Release",
    path: ".github/workflows/release.yml",
    event: "workflow_dispatch",
    job: "deploy-webapp / deploy",
  },
  {
    name: "Deploy Webapp",
    path: ".github/workflows/deploy-webapp.yml",
    event: "workflow_dispatch",
    job: "deploy",
  },
  {
    name: "Deploy MCP Production",
    path: ".github/workflows/deploy-mcp-prod.yml",
    event: "workflow_dispatch",
    job: "deploy",
  },
  {
    name: "Deploy Slack app",
    path: ".github/workflows/deploy-slack-app.yml",
    event: "push",
    job: "Deploy to Railway",
  },
  {
    name: "Deploy Discord app",
    path: ".github/workflows/deploy-discord-app.yml",
    event: "push",
    job: "Deploy to Railway",
  },
  {
    name: "Deploy Soundcheck",
    path: ".github/workflows/deploy-soundcheck.yml",
    event: "push",
    job: "Deploy to Railway",
  },
];

function workflowRun(
  name: string,
  event = "workflow_dispatch",
  branch = "main",
  runRepository = repository,
  headRepository: string | null = runRepository,
) {
  return {
    repository: { full_name: runRepository },
    workflow_run: {
      id: 48392017,
      workflow_id: 41,
      run_attempt: 1,
      name,
      display_title: name,
      event,
      head_branch: branch,
      head_repository: headRepository
        ? { full_name: headRepository }
        : undefined,
    },
  };
}

function build(
  event: ReturnType<typeof workflowRun>,
  workflowPath: string,
  jobs: unknown[],
) {
  return buildDeploymentNotification(event, {
    repository,
    serverUrl,
    workflowPath,
    jobs,
  });
}

describe("Inspector production deployment outcome notifications", () => {
  it.each(workflowCases)(
    "reports a failed production job for $name",
    ({ name, path, event, job }) => {
      const jobs = [{ name: job, status: "completed", conclusion: "failure" }];
      if (name === "Deploy MCP Production") {
        jobs.push(
          {
            name: "verify-staging",
            status: "completed",
            conclusion: "success",
          },
          {
            name: "eval-gate / run-suite",
            status: "completed",
            conclusion: "success",
          },
        );
      }
      const notification = build(workflowRun(name, event), path, jobs);
      expect(notification).toMatchObject({ kind: "failed" });
      expect(notification?.text).toContain(
        "https://github.com/MCPJam/inspector/actions/runs/48392017/attempts/1|",
      );
      expect(notification?.text).toContain(`\`${job}\``);
    },
  );

  it("classifies a versioned Release title from workflow metadata", async () => {
    const event = workflowRun("Release 1.2.3");
    const originalName = event.workflow_run.name;
    const originalDisplayTitle = event.workflow_run.display_title;
    const requests: URL[] = [];
    const fetchImpl = async (input: URL | RequestInfo) => {
      const url = new URL(input.toString());
      requests.push(url);
      return Response.json(
        url.pathname.endsWith("/workflows/41")
          ? {
              id: 41,
              name: "Release",
              path: ".github/workflows/release.yml",
            }
          : {
              total_count: 1,
              jobs: [{ name: "shipped", conclusion: "failure" }],
            },
      );
    };
    const notification = await fetchDeploymentNotification(event, {
      repository,
      serverUrl,
      apiUrl,
      token: "test-token",
      fetchImpl,
    });
    expect(notification).toMatchObject({ kind: "failed" });
    expect(notification?.text).toContain("`shipped`");
    expect("workflow" in event).toBe(false);
    expect(event.workflow_run.name).toBe(originalName);
    expect(event.workflow_run.display_title).toBe(originalDisplayTitle);
    expect(requests.map((url) => url.pathname)).toEqual([
      "/repos/MCPJam/inspector/actions/workflows/41",
      "/repos/MCPJam/inspector/actions/runs/48392017/attempts/1/jobs",
    ]);
  });

  it("reports skipped direct production jobs when their gates passed", () => {
    const event = workflowRun("Deploy Webapp");
    const notification = build(event, ".github/workflows/deploy-webapp.yml", [
      { name: "deploy", status: "completed", conclusion: "skipped" },
    ]);
    expect(notification).toMatchObject({ kind: "skipped" });
    expect(notification?.text).toContain("`deploy` was skipped");
  });

  it.each([
    { steps: [{ name: "Deploy", conclusion: "success" }], kind: null },
    { steps: [{ name: "Deploy", conclusion: "skipped" }], kind: "skipped" },
    { steps: [{ name: "Deploy", conclusion: "failure" }], kind: "failed" },
    { steps: [{ name: "Checkout", conclusion: "success" }], kind: "failed" },
  ])(
    "checks the Discord rollout step inside a green job ($kind)",
    ({ steps, kind }) => {
      const result = build(
        workflowRun("Deploy Discord app", "push"),
        ".github/workflows/deploy-discord-app.yml",
        [{ name: "Deploy to Railway", conclusion: "success", steps }],
      );
      if (kind === null) expect(result).toBeNull();
      else {
        expect(result?.kind).toBe(kind);
        expect(result?.text).toContain("`Deploy to Railway / Deploy`");
      }
    },
  );

  it("does not report expected optional skips in Release runs", () => {
    const event = workflowRun("Release");
    const notification = build(event, ".github/workflows/release.yml", [
      { name: "publish-evals-action", conclusion: "skipped" },
      { name: "publish-packages", conclusion: "skipped" },
      { name: "docker-release / prepare", conclusion: "skipped" },
      { name: "docker-release / Build amd64", conclusion: "skipped" },
      { name: "docker-release / Build arm64", conclusion: "skipped" },
      { name: "docker-release / publish", conclusion: "skipped" },
      { name: "docker-publish / prepare", conclusion: "skipped" },
      { name: "docker-publish / publish", conclusion: "skipped" },
      { name: "build-mac / build-mac", conclusion: "skipped" },
      { name: "build-windows / make-windows", conclusion: "skipped" },
      { name: "finalize", conclusion: "skipped" },
      { name: "deploy-backend-prod", conclusion: "skipped" },
      { name: "deploy-webapp / deploy", conclusion: "skipped" },
      { name: "deploy-slack-app / Deploy to Railway", conclusion: "skipped" },
      { name: "roll-out-hosted-template", conclusion: "skipped" },
    ]);
    expect(notification).toBeNull();
  });

  it.each([
    "publish-evals-action",
    "publish-packages",
    "docker-release / prepare",
    "docker-release / Build amd64",
    "docker-release / Build arm64",
    "docker-release / publish",
    "docker-publish / prepare",
    "docker-publish / publish",
    "build-mac / build-mac",
    "build-windows / make-windows",
    "finalize",
    "shipped",
  ])("reports a failed Release production job: %s", (jobName) => {
    const notification = build(
      workflowRun("Release"),
      ".github/workflows/release.yml",
      [{ name: jobName, conclusion: "failure" }],
    );
    expect(notification).toMatchObject({ kind: "failed" });
    expect(notification?.text).toContain(`\`${jobName}\``);
  });

  it("reports Release shipped validation failure alongside historical optional skips", () => {
    const notification = build(
      workflowRun("Release"),
      ".github/workflows/release.yml",
      [
        { name: "deploy-backend-prod", conclusion: "skipped" },
        { name: "publish-evals-action", conclusion: "skipped" },
        { name: "deploy-webapp / deploy", conclusion: "skipped" },
        { name: "deploy-webapp / smoke / smoke", conclusion: "skipped" },
        { name: "deploy-slack-app / Deploy to Railway", conclusion: "skipped" },
        { name: "roll-out-hosted-template", conclusion: "skipped" },
        { name: "docker-release / publish", conclusion: "skipped" },
        { name: "publish-packages", conclusion: "skipped" },
        { name: "docker-publish / publish", conclusion: "skipped" },
        { name: "finalize", conclusion: "skipped" },
        { name: "shipped", conclusion: "failure" },
      ],
    );
    expect(notification).toMatchObject({ kind: "failed" });
    expect(notification?.text).toContain("`shipped`");
    expect(notification?.text).not.toContain(
      "`deploy-backend-prod` was skipped",
    );
    expect(notification?.text).not.toContain(
      "`deploy-webapp / deploy` was skipped",
    );
  });

  it.each(["docker-release / prepare", "docker-publish / prepare"])(
    "reports a Docker preparation failure exactly once: %s",
    (jobName) => {
      const notification = build(
        workflowRun("Release"),
        ".github/workflows/release.yml",
        [
          { name: jobName, conclusion: "failure" },
          {
            name: jobName.replace("prepare", "publish"),
            conclusion: "skipped",
          },
        ],
      );
      expect(notification).toMatchObject({ kind: "failed" });
      expect(notification?.text).toContain(`\`${jobName}\``);
      expect(
        notification?.text.match(new RegExp("`" + jobName + "`", "g")),
      ).toHaveLength(1);
      expect(notification?.text).not.toContain(
        `\`${jobName.replace("prepare", "publish")}\` was skipped`,
      );
    },
  );

  it("reports Release follow-on skips only after the webapp deployed", () => {
    const event = workflowRun("Release");
    const notification = build(event, ".github/workflows/release.yml", [
      { name: "deploy-webapp / deploy", conclusion: "success" },
      { name: "deploy-webapp / smoke / smoke", conclusion: "success" },
      { name: "deploy-slack-app / Deploy to Railway", conclusion: "skipped" },
      { name: "roll-out-hosted-template", conclusion: "skipped" },
    ]);
    expect(notification).toMatchObject({ kind: "skipped" });
    expect(notification?.text).toContain(
      "`deploy-slack-app / Deploy to Railway` was skipped",
    );
    expect(notification?.text).toContain(
      "`roll-out-hosted-template` was skipped",
    );
  });

  it("reports webapp smoke failure without blaming its intentional follow-on skips", () => {
    const event = workflowRun("Release");
    const notification = build(event, ".github/workflows/release.yml", [
      { name: "deploy-webapp / deploy", conclusion: "success" },
      { name: "deploy-webapp / smoke / smoke", conclusion: "failure" },
      { name: "deploy-slack-app / Deploy to Railway", conclusion: "skipped" },
      { name: "roll-out-hosted-template", conclusion: "skipped" },
    ]);
    expect(notification).toMatchObject({ kind: "failed" });
    expect(notification?.text).toContain("`deploy-webapp / smoke / smoke`");
    expect(notification?.text).not.toContain(
      "`deploy-slack-app / Deploy to Railway` was skipped",
    );
    expect(notification?.text).not.toContain(
      "`roll-out-hosted-template` was skipped",
    );
  });

  it("does not treat a gated MCP promotion as a deployment failure", () => {
    const event = workflowRun("Deploy MCP Production");
    const notification = build(event, ".github/workflows/deploy-mcp-prod.yml", [
      { name: "verify-staging", conclusion: "failure" },
      { name: "eval-gate / run-suite", conclusion: "failure" },
      { name: "deploy", conclusion: "skipped" },
    ]);
    expect(notification).toBeNull();
  });

  it("reports a skipped MCP promotion when staging and the eval gate did not block it", () => {
    const event = workflowRun("Deploy MCP Production");
    const notification = build(event, ".github/workflows/deploy-mcp-prod.yml", [
      { name: "verify-staging", conclusion: "success" },
      { name: "eval-gate / run-suite", conclusion: "skipped" },
      { name: "deploy", conclusion: "skipped" },
    ]);
    expect(notification).toMatchObject({ kind: "skipped" });
  });

  it("ignores version-PR, staging, non-main manual, and fork runs", () => {
    const releasePath = ".github/workflows/release.yml";
    expect(
      build(
        workflowRun("Release", "pull_request", "release/3.26.1"),
        releasePath,
        [{ name: "deploy-webapp / deploy", conclusion: "failure" }],
      ),
    ).toBeNull();
    expect(
      build(
        workflowRun("Release", "workflow_dispatch", "release/3.26.1"),
        releasePath,
        [{ name: "deploy-webapp / deploy", conclusion: "failure" }],
      ),
    ).toBeNull();
    expect(
      build(
        workflowRun("Deploy Staging", "push"),
        ".github/workflows/deploy-staging.yml",
        [{ name: "deploy", conclusion: "failure" }],
      ),
    ).toBeNull();
    expect(
      build(
        workflowRun(
          "Deploy MCP Production",
          "workflow_dispatch",
          "feature/validation",
        ),
        ".github/workflows/deploy-mcp-prod.yml",
        [{ name: "deploy", conclusion: "failure" }],
      ),
    ).toBeNull();
    expect(
      build(
        workflowRun(
          "Deploy Webapp",
          "workflow_dispatch",
          "main",
          "fork/inspector",
        ),
        ".github/workflows/deploy-webapp.yml",
        [{ name: "deploy", conclusion: "failure" }],
      ),
    ).toBeNull();
  });

  it("requires the event workflow path to match the allowlist", () => {
    const event = workflowRun("Deploy Webapp");
    expect(
      build(event, ".github/workflows/deploy-staging.yml", [
        { name: "deploy", conclusion: "failure" },
      ]),
    ).toBeNull();
  });

  it("ignores preview-router outcomes outside this production listener scope", () => {
    expect(
      build(
        workflowRun("Deploy preview router", "push"),
        ".github/workflows/deploy-preview-router.yml",
        [{ name: "deploy", conclusion: "failure" }],
      ),
    ).toBeNull();
  });

  it("fails closed when the event omits same-repository head provenance", () => {
    const event = workflowRun(
      "Deploy Webapp",
      "workflow_dispatch",
      "main",
      repository,
      null,
    );
    expect(
      build(event, ".github/workflows/deploy-webapp.yml", [
        { name: "deploy", conclusion: "failure" },
      ]),
    ).toBeNull();
  });

  it("verifies workflow identity and reads the triggering attempt jobs", async () => {
    const event = workflowRun("Deploy Webapp");
    const requests: { url: URL; init: RequestInit }[] = [];
    const fetchImpl = async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(input.toString());
      requests.push({ url, init: init ?? {} });
      const body = url.pathname.endsWith("/workflows/41")
        ? {
            id: 41,
            name: "Deploy Webapp",
            path: ".github/workflows/deploy-webapp.yml",
          }
        : {
            total_count: 1,
            jobs: [{ name: "deploy", conclusion: "failure" }],
          };
      return { ok: true, json: async () => body } as Response;
    };

    const notification = await fetchDeploymentNotification(event, {
      repository,
      serverUrl,
      apiUrl,
      token: "test-token",
      fetchImpl,
    });
    expect(notification?.kind).toBe("failed");
    expect(requests.map(({ url }) => url.pathname)).toEqual([
      "/repos/MCPJam/inspector/actions/workflows/41",
      "/repos/MCPJam/inspector/actions/runs/48392017/attempts/1/jobs",
    ]);
    expect(requests[1]?.url.searchParams.get("per_page")).toBe("30");
    expect(requests[0]?.init.headers).toMatchObject({
      authorization: "Bearer test-token",
    });
  });

  it.each([
    {
      field: "id",
      metadata: {
        id: 42,
        name: "Release",
        path: ".github/workflows/release.yml",
      },
    },
    {
      field: "name",
      metadata: {
        id: 41,
        name: "Release 1.2.3",
        path: ".github/workflows/release.yml",
      },
    },
    {
      field: "path",
      metadata: {
        id: 41,
        name: "Release",
        path: ".github/workflows/deploy-webapp.yml",
      },
    },
  ])(
    "rejects a workflow API $field mismatch before reading jobs",
    async ({ metadata }) => {
      const requests: URL[] = [];
      const notification = await fetchDeploymentNotification(
        workflowRun("Release 1.2.3"),
        {
          repository,
          serverUrl,
          apiUrl,
          token: "test-token",
          fetchImpl: async (input: URL | RequestInfo) => {
            const url = new URL(input.toString());
            requests.push(url);
            return Response.json(
              url.pathname.endsWith("/workflows/41")
                ? metadata
                : {
                    total_count: 1,
                    jobs: [{ name: "shipped", conclusion: "failure" }],
                  },
            );
          },
        },
      );
      expect(notification).toBeNull();
      expect(requests.map((url) => url.pathname)).toEqual([
        "/repos/MCPJam/inspector/actions/workflows/41",
      ]);
    },
  );

  it.each([
    {
      guard: "repository",
      event: workflowRun(
        "Release 1.2.3",
        "workflow_dispatch",
        "main",
        "fork/inspector",
      ),
    },
    {
      guard: "head repository",
      event: workflowRun(
        "Release 1.2.3",
        "workflow_dispatch",
        "main",
        repository,
        "fork/inspector",
      ),
    },
    {
      guard: "branch",
      event: workflowRun("Release 1.2.3", "workflow_dispatch", "feature"),
    },
    {
      guard: "event",
      event: workflowRun("Release 1.2.3", "schedule"),
    },
  ])("rejects an invalid $guard before metadata reads", async ({ event }) => {
    const requests: URL[] = [];
    const notification = await fetchDeploymentNotification(event, {
      repository,
      serverUrl,
      apiUrl,
      token: "test-token",
      fetchImpl: async (input: URL | RequestInfo) => {
        requests.push(new URL(input.toString()));
        return Response.json({});
      },
    });
    expect(notification).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it("recovers a transient gateway failure and reads the last job page", async () => {
    vi.useFakeTimers();
    try {
      const pages: string[] = [];
      const notificationPromise = fetchDeploymentNotification(
        workflowRun("Deploy Webapp"),
        {
          repository,
          serverUrl,
          apiUrl,
          token: "test-token",
          fetchImpl: async (input: URL | RequestInfo) => {
            const url = new URL(input.toString());
            const page = url.searchParams.get("page");
            if (!page)
              return Response.json({
                id: 41,
                name: "Deploy Webapp",
                path: ".github/workflows/deploy-webapp.yml",
              });
            pages.push(page);
            if (pages.length === 1)
              return new Response(null, { status: 502 });
            const jobs =
              page === "1"
                ? Array.from({ length: 30 }, (_, i) => ({
                    name: `build-${i}`,
                    conclusion: "success",
                  }))
                : [{ name: "deploy", conclusion: "failure" }];
            return Response.json({ total_count: 31, jobs });
          },
        },
      );
      await vi.runAllTimersAsync();
      const notification = await notificationPromise;
      expect(pages).toEqual(["1", "1", "2"]);
      expect(notification?.kind).toBe("failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops when GitHub returns an empty page before its reported total", async () => {
    await expect(
      fetchDeploymentNotification(workflowRun("Deploy Webapp"), {
        repository,
        serverUrl,
        apiUrl,
        token: "test-token",
        fetchImpl: async (input: URL | RequestInfo) =>
          Response.json(
            new URL(input.toString()).searchParams.has("page")
              ? { total_count: 1, jobs: [] }
              : {
                  id: 41,
                  name: "Deploy Webapp",
                  path: ".github/workflows/deploy-webapp.yml",
                },
          ),
      }),
    ).rejects.toThrow("incomplete deployment job list");
  });

  it("combines prior jobs when a partial rerun omits them from the latest attempt", async () => {
    const event = workflowRun("Deploy Webapp");
    event.workflow_run.run_attempt = 2;
    const requests: URL[] = [];
    const fetchImpl = async (input: URL | RequestInfo) => {
      const url = new URL(input.toString());
      requests.push(url);
      const body = url.pathname.endsWith("/workflows/41")
        ? {
            id: 41,
            name: "Deploy Webapp",
            path: ".github/workflows/deploy-webapp.yml",
          }
        : url.pathname.includes("/attempts/2/")
          ? { total_count: 1, jobs: [{ name: "smoke", conclusion: "success" }] }
          : {
              total_count: 1,
              jobs: [{ name: "deploy", conclusion: "success" }],
            };
      return { ok: true, json: async () => body } as Response;
    };

    expect(
      await fetchDeploymentNotification(event, {
        repository,
        serverUrl,
        apiUrl,
        token: "test-token",
        fetchImpl,
      }),
    ).toBeNull();
    expect(requests.map((url) => url.pathname)).toEqual([
      "/repos/MCPJam/inspector/actions/workflows/41",
      "/repos/MCPJam/inspector/actions/runs/48392017/attempts/2/jobs",
      "/repos/MCPJam/inspector/actions/runs/48392017/attempts/1/jobs",
    ]);
  });

  it.each([
    {
      name: "preserves a failure from the triggering attempt",
      attemptTwo: { name: "deploy", conclusion: "failure" },
      attemptOne: { name: "deploy", conclusion: "success" },
      kind: "failed",
    },
    {
      name: "does not use a later failure for the triggering attempt",
      attemptTwo: { name: "deploy", conclusion: "success" },
      attemptOne: { name: "deploy", conclusion: "success" },
      kind: null,
    },
  ])("$name", async ({ attemptTwo, attemptOne, kind }) => {
    const event = workflowRun("Deploy Webapp");
    event.workflow_run.run_attempt = 2;
    const requests: URL[] = [];
    const fetchImpl = async (input: URL | RequestInfo) => {
      const url = new URL(input.toString());
      requests.push(url);
      const body = url.pathname.endsWith("/workflows/41")
        ? {
            id: 41,
            name: "Deploy Webapp",
            path: ".github/workflows/deploy-webapp.yml",
          }
        : url.pathname.includes("/attempts/2/")
          ? { total_count: 1, jobs: [attemptTwo] }
          : { total_count: 1, jobs: [attemptOne] };
      return { ok: true, json: async () => body } as Response;
    };

    const notification = await fetchDeploymentNotification(event, {
      repository,
      serverUrl,
      apiUrl,
      token: "test-token",
      fetchImpl,
    });
    expect(notification?.kind ?? null).toBe(kind);
    if (kind) {
      expect(notification?.text).toContain(
        "https://github.com/MCPJam/inspector/actions/runs/48392017/attempts/2|",
      );
    }
    expect(requests.some((url) => url.pathname.includes("/attempts/3/"))).toBe(
      false,
    );
  });

  it("posts Slack messages only through an injected fetch implementation", async () => {
    let requestUrl = "";
    let request: RequestInit | undefined;
    await postSlackNotification({
      token: "test-token",
      channel: "C0INFRA",
      text: "A production deployment failed.",
      fetchImpl: async (input: URL | RequestInfo, init?: RequestInit) => {
        requestUrl = input.toString();
        request = init;
        return { ok: true, json: async () => ({ ok: true }) } as Response;
      },
    });
    expect(requestUrl).toBe("https://slack.com/api/chat.postMessage");
    expect(JSON.parse(String(request?.body))).toMatchObject({
      channel: "C0INFRA",
      text: "A production deployment failed.",
      unfurl_links: false,
      unfurl_media: false,
    });
  });

  it("listens only to completed, main-branch production workflows with read permissions", () => {
    expect(Object.keys(listenerWorkflow.on)).toEqual(["workflow_run"]);
    expect(listenerWorkflow.on.workflow_run).toMatchObject({
      workflows: workflowCases.map(({ name }) => name),
      types: ["completed"],
      branches: ["main"],
    });
    expect(listenerWorkflow.permissions).toEqual({
      actions: "read",
      contents: "read",
    });
    expect(listenerWorkflow.jobs.notify.if).toBe(
      [
        "github.repository == 'MCPJam/inspector'",
        "github.event.workflow_run.head_repository.full_name == 'MCPJam/inspector'",
        "github.event.workflow_run.head_branch == 'main'",
      ].join(" && "),
    );
    expect(listenerWorkflow.jobs.notify.environment).toBeUndefined();
    const steps = listenerWorkflow.jobs.notify.steps;
    const checkout = steps.find((step: { uses?: string }) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    expect(checkout?.with).toMatchObject({
      ref: "${{ github.sha }}",
      "persist-credentials": false,
    });
    expect(
      steps.some((step: { uses?: string }) =>
        step.uses?.startsWith("actions/download-artifact@"),
      ),
    ).toBe(false);
    expect(
      steps.some((step: { run?: string }) =>
        step.run?.includes("repository_dispatch"),
      ),
    ).toBe(false);
  });
});
