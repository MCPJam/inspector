// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fetchDeploymentNotification } from "../../../.github/scripts/report-production-deploy-outcome.mjs";

const repository = "MCPJam/inspector";
const repo = { full_name: repository };
const path = ".github/workflows/release.yml";
const sha = "a".repeat(40);
const runId = 180;
const workflowId = 42;
const storage =
  "https://runner.blob.core.windows.net/logs/fixture?signature=fixture";
const command =
  'node .github/scripts/release-plan.mjs "$RUNNER_TEMP/unpublished.json"';
const skipped = { name: "deploy-webapp", conclusion: "skipped" };
const failure = { name: "shipped", conclusion: "failure" };
const deploy = (conclusion = "success") => ({
  name: "deploy-webapp / deploy",
  conclusion,
});
const smoke = { name: "deploy-webapp / smoke / smoke", conclusion: "success" };
const recovered = [
  deploy(),
  smoke,
  { name: "deploy-slack-app / Deploy to Railway", conclusion: "success" },
  { name: "roll-out-hosted-template", conclusion: "success" },
];
const planStep = {
  name: "Compute release plan",
  conclusion: "success",
  started_at: "2026-01-01T01:00:00Z",
  completed_at: "2026-01-01T01:00:02Z",
};

function preflight(attempt: number, overrides = {}) {
  return {
    id: 280 + attempt,
    name: "preflight",
    run_id: runId,
    run_attempt: attempt,
    head_sha: sha,
    conclusion: "success",
    steps: [planStep],
    ...overrides,
  };
}

function lines(input = "true", publish = "true", desktop = "false") {
  return [
    "##[group]Run preflight",
    command,
    "env:",
    "  DEPLOY_WEBAPP: " + input,
    "##[endgroup]",
    "publish_inspector=" + publish,
    "desktop_only=" + desktop,
  ];
}

function log(rows = lines()) {
  return rows.map((row) => "2026-01-01T01:00:02.9876543Z " + row).join("\r\n");
}

function streamed(value: string) {
  const bytes = new TextEncoder().encode(value);
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 17)
          controller.enqueue(bytes.subarray(i, i + 17));
        controller.close();
      },
    }),
  );
}

async function report(
  attempts: unknown[][],
  options: {
    logs?: Partial<Record<number, string>>;
    first?: () => Response;
    download?: () => Response;
    run?: Record<string, unknown>;
    apiUrl?: string;
  } = {},
) {
  const calls: number[] = [];
  const unexpected: string[] = [];
  let downloads = 0;
  let usedSignal: AbortSignal | null | undefined;
  const result = await fetchDeploymentNotification(
    {
      repository: repo,
      workflow_run: {
        id: runId,
        workflow_id: workflowId,
        run_attempt: attempts.length,
        repository: repo,
        head_repository: repo,
        head_branch: "main",
        head_sha: sha,
        event: "workflow_dispatch",
        status: "completed",
        path,
        ...options.run,
      },
    },
    {
      repository,
      serverUrl: "https://github.com",
      apiUrl: options.apiUrl,
      token: "test-token",
      fetchImpl: async (url: URL, init?: RequestInit) => {
        if (url.origin === "https://runner.blob.core.windows.net") {
          downloads += 1;
          expect(url.href).toBe(storage);
          expect(new Headers(init?.headers).has("authorization")).toBe(false);
          expect(new Headers(init?.headers).has("cookie")).toBe(false);
          expect(init).toMatchObject({
            redirect: "manual",
            credentials: "omit",
            signal: usedSignal,
          });
          return (
            options.download?.() ??
            streamed(options.logs?.[calls.at(-1) ?? 0] ?? log())
          );
        }
        const match = /\/attempts\/(\d+)\/jobs$/.exec(url.pathname);
        if (match) {
          const jobs = attempts[Number(match[1]) - 1];
          return Response.json({ total_count: jobs.length, jobs });
        }
        if (url.pathname.endsWith(`/workflows/${workflowId}`)) {
          return Response.json({ id: workflowId, name: "Release", path });
        }
        const job =
          /^\/repos\/MCPJam\/inspector\/actions\/jobs\/(\d+)\/logs$/.exec(
            url.pathname,
          );
        if (!job) {
          unexpected.push(url.origin);
          throw new Error("Unexpected fixture endpoint");
        }
        calls.push(Number(job[1]));
        expect(url.origin).toBe("https://api.github.com");
        expect(init).toMatchObject({ redirect: "manual", credentials: "omit" });
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer test-token",
        );
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        usedSignal = init?.signal;
        return options.first?.() ?? Response.redirect(storage, 302);
      },
    },
  );
  expect(unexpected).toEqual([]);
  return { text: result?.text ?? "", calls, downloads };
}

describe("Release webapp intent", () => {
  it("reports a requested bare skip and preserves the independent failure", async () => {
    const result = await report([[preflight(1), skipped, failure]]);
    expect(result).toMatchObject({ calls: [281], downloads: 1 });
    expect(result.text).toContain("`deploy-webapp / deploy` was skipped");
    expect(result.text).toContain("`shipped` did not complete successfully");
  });

  it.each([
    ["opt-out", lines("false")],
    ["desktop-only", lines("true", "false", "true")],
    ["contradictory", lines("true", "true", "true")],
    ["unresolved", lines("true", "false", "false")],
    ["duplicate output", [...lines(), "publish_inspector=false"]],
    [
      "no runner group close",
      lines().filter((line) => line !== "##[endgroup]"),
    ],
    [
      "new runner group",
      [...lines().slice(0, 5), "##[group]Run other", ...lines().slice(5)],
    ],
    [
      "wrong command",
      lines().map((line) => (line === command ? command + " extra" : line)),
    ],
    ["duplicate command", [...lines(), command]],
    ["duplicate env", [...lines().slice(0, 3), "env:", ...lines().slice(3)]],
  ])("keeps the bare skip quiet for %s", async (_name, rows) => {
    const result = await report([[preflight(1), skipped, failure]], {
      logs: { 281: log(rows) },
    });
    expect(result).toMatchObject({ calls: [281], downloads: 1 });
    expect(result.text).not.toContain("deploy-webapp");
    expect(result.text).toContain("`shipped` did not complete successfully");
  });

  it("ignores fields and unrelated output outside the step window", async () => {
    const source = [
      "2026-01-01T00:59:59.999Z publish_inspector=false",
      log(),
      "2026-01-01T01:00:03.000Z desktop_only=true",
    ].join("\n");
    const result = await report([[preflight(1), skipped]], {
      logs: { 281: source },
    });
    expect(result.text).toContain("`deploy-webapp / deploy` was skipped");
  });

  it.each([
    { run_id: runId + 1 },
    { head_sha: "b".repeat(40) },
    { run_attempt: 2 },
    { steps: [{ ...planStep, conclusion: "failure" }] },
    { steps: [planStep, planStep] },
    { steps: [{ ...planStep, completed_at: undefined }] },
  ])(
    "does not request a log for mismatched or incomplete job metadata: %j",
    async (override) => {
      const result = await report([[preflight(1, override), skipped, failure]]);
      expect(result).toMatchObject({ calls: [], downloads: 0 });
      expect(result.text).toContain("`shipped` did not complete successfully");
      expect(result.text).not.toContain("deploy-webapp");
    },
  );

  it.each([
    { path: ".github/workflows/unrelated.yml" },
    { repository: { full_name: "fork/inspector" } },
    { head_repository: { full_name: "fork/inspector" } },
    { head_branch: "feature" },
    { status: "in_progress" },
  ])("does not request a log for untrusted run metadata: %j", async (run) => {
    const result = await report([[preflight(1), skipped]], { run });
    expect(result).toMatchObject({ calls: [], downloads: 0 });
  });

  it("does not authorize log reads on a different API origin", async () => {
    const result = await report([[preflight(1), skipped]], {
      apiUrl: "https://example.test",
    });
    expect(result).toMatchObject({ calls: [], downloads: 0, text: "" });
  });

  it.each([
    "https://runner.blob.core.windows.net.example.test/log",
    "http://runner.blob.core.windows.net/log",
    "https://runner.blob.core.windows.net:8443/log",
    "https://user@runner.blob.core.windows.net/log",
    "https://api.github.com/log",
    "//runner.blob.core.windows.net/log",
  ])("does not follow an unapproved redirect: %s", async (location) => {
    const result = await report([[preflight(1), skipped, failure]], {
      first: () => new Response(null, { status: 302, headers: { location } }),
    });
    expect(result).toMatchObject({ calls: [281], downloads: 0 });
    expect(result.text).toContain("`shipped` did not complete successfully");
    expect(result.text).not.toContain("deploy-webapp");
  });

  it.each([
    ["expired", () => new Response(null, { status: 403 })],
    ["second redirect", () => Response.redirect("https://example.test", 302)],
    ["missing body", () => new Response(null)],
    [
      "declared oversize",
      () => new Response(log(), { headers: { "content-length": "2097153" } }),
    ],
    [
      "streamed oversize",
      () => new Response(log() + "\n" + "x\n".repeat(1048576)),
    ],
    ["overlong line", () => new Response(log() + "\n" + "x".repeat(65537))],
    ["invalid UTF-8", () => new Response(Uint8Array.of(0xc0))],
    [
      "incomplete stream",
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("fixture transport error"));
            },
          }),
        ),
    ],
  ] as const)(
    "preserves existing findings after %s",
    async (_name, download) => {
      const result = await report([[preflight(1), skipped, failure]], {
        download,
      });
      expect(result).toMatchObject({ calls: [281], downloads: 1 });
      expect(result.text).toContain("`shipped` did not complete successfully");
      expect(result.text).not.toContain("deploy-webapp");
    },
  );

  it("does not re-report a prior nested failure after a desktop-only replan", async () => {
    const result = await report(
      [
        [preflight(1), deploy("failure")],
        [preflight(2), skipped],
      ],
      {
        logs: { 282: log(lines("true", "false", "true")) },
      },
    );
    expect(result).toEqual({ text: "", calls: [282], downloads: 1 });
  });

  it("preserves a prior nested failure when a newer bare skip has unknown intent", async () => {
    const result = await report(
      [
        [preflight(1), deploy("failure")],
        [preflight(2), skipped],
      ],
      {
        download: () => new Response(null, { status: 403 }),
      },
    );
    expect(result).toMatchObject({ calls: [282], downloads: 1 });
    expect(result.text).toContain(
      "`deploy-webapp / deploy` did not complete successfully",
    );
    expect(result.text).not.toContain("was skipped");
  });

  it("does not inherit smoke or other nested jobs across a bare skip", async () => {
    const result = await report([recovered, [skipped], [deploy()]]);
    expect(result).toMatchObject({ calls: [], downloads: 0 });
    expect(result.text).toContain(
      "`deploy-webapp / smoke / smoke` was not reported",
    );
  });

  it("inherits preflight for a newer skipped deploy when it was not rerun", async () => {
    const result = await report([[preflight(1), ...recovered], [skipped]]);
    expect(result).toMatchObject({ calls: [281], downloads: 1 });
    expect(result.text).toContain("`deploy-webapp / deploy` was skipped");
    expect(result.text).not.toContain("smoke");
  });

  it("keeps the older preflight for an inherited skip after an unrelated rerun", async () => {
    const result = await report([
      [preflight(1), skipped],
      [preflight(2), failure],
    ]);
    expect(result).toMatchObject({ calls: [281], downloads: 1 });
    expect(result.text).toContain("`deploy-webapp / deploy` was skipped");
    expect(result.text).toContain("`shipped` did not complete successfully");
  });

  it.each([
    [preflight(2), preflight(2, { id: 782 })],
    [preflight(2, { steps: [{ ...planStep, conclusion: "failure" }] })],
  ])(
    "does not fall back to an older plan when the newer attempt has ambiguous or failed preflight",
    async (...newer) => {
      const result = await report([
        [preflight(1), ...recovered],
        [...newer, skipped, failure],
      ]);
      expect(result).toMatchObject({ calls: [], downloads: 0 });
      expect(result.text).toContain("`shipped` did not complete successfully");
      expect(result.text).not.toContain("deploy-webapp");
    },
  );

  it("stays quiet after recovery and does not read a plan", async () => {
    expect(await report([[preflight(1), skipped], recovered])).toEqual({
      text: "",
      calls: [],
      downloads: 0,
    });
  });

  it("keeps a nested failure after an unrelated partial retry", async () => {
    const result = await report([[deploy("failure")], [failure]]);
    expect(result).toMatchObject({ calls: [], downloads: 0 });
    expect(result.text).toContain(
      "`deploy-webapp / deploy` did not complete successfully",
    );
    expect(result.text).toContain("`shipped` did not complete successfully");
  });
});
