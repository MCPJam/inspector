/**
 * The DECLARED origin a launch carries — and where it does not go.
 *
 * The platform stamps `source` itself, and everything over the public API is
 * `api`: a CLI run, a GitHub Actions job and an MCP agent are indistinguishable
 * there, because from the server's side all three are API calls. Deriving the
 * difference from `user-agent` was tried and removed as forgeable. So the
 * difference is DECLARED, and these tests pin the three properties that keep
 * that honest:
 *
 *   * it rides HEADERS, so an older deployment ignores it instead of 400ing on
 *     a `.strict()` body it does not know;
 *   * it goes ONLY on calls that create a run — a claim on a read is a
 *     claim about nothing;
 *   * it belongs to the HOST PROCESS, set once at construction, so an agent
 *     cannot pick its own badge through a tool argument.
 */
import { describe, expect, it, vi } from "vitest";
import {
  CLIENT_DECLARATION_HEADER,
  PlatformApiClient,
  RUN_LAUNCH_HEADERS,
} from "../../src/platform/index.js";

type FetchMock = ReturnType<typeof vi.fn>;

const ok = () =>
  new Response(JSON.stringify({ runId: "run_1" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function makeClient(
  fetchMock: FetchMock,
  options: Partial<ConstructorParameters<typeof PlatformApiClient>[0]> = {}
): PlatformApiClient {
  return new PlatformApiClient({
    baseUrl: "https://api.example.com/api/v1",
    getAuth: () => "sk_real_credential",
    fetch: fetchMock as unknown as typeof fetch,
    ...options,
  });
}

const headersOf = (fetchMock: FetchMock, call = 0): Record<string, string> =>
  fetchMock.mock.calls[call][1].headers as Record<string, string>;

const CLI_LAUNCHER = {
  kind: "cli",
  client: "mcpjam-cli",
  version: "8.2.0",
} as const;

describe("declared launch context", () => {
  it("declares CI on a Journey run but not the estimate", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    const client = makeClient(fetchMock, {
      ci: { provider: "github_actions", commitSha: "a1b2c3" },
    });
    const projectId = "p";
    const selection = {
      suiteId: "s",
      caseId: "c",
      revisionId: "r",
      environmentId: "e",
    };
    await client.estimateEvalJourney({ projectId, body: selection });
    await client.runEvalJourney({
      projectId,
      body: {
        ...selection,
        confirmSpend: true,
        idempotencyKey: "once",
        reviewedCapability: {
          selection: { projectId, ...selection },
          available: true,
          goalCompletion: { role: "required", threshold: 0.8 },
          mockId: "m",
          mockVersion: 1,
        },
      },
    });
    expect(headersOf(fetchMock)[RUN_LAUNCH_HEADERS.ci]).toBeUndefined();
    expect(
      JSON.parse(headersOf(fetchMock, 1)[RUN_LAUNCH_HEADERS.ci]!)
    ).toMatchObject({ commitSha: "a1b2c3" });
  });

  it("rides headers on a run launch", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await makeClient(fetchMock, {
      launcher: { ...CLI_LAUNCHER },
      ci: {
        provider: "github_actions",
        commitSha: "a1b2c3",
        branch: "main",
        runId: "42.1",
        job: "evals",
      },
    }).createEvalRun({ projectId: "p1", body: { suiteId: "s1" } });

    const headers = headersOf(fetchMock);
    expect(JSON.parse(headers[RUN_LAUNCH_HEADERS.launcher]!)).toEqual({
      kind: "cli",
      client: "mcpjam-cli",
      version: "8.2.0",
    });
    expect(JSON.parse(headers[RUN_LAUNCH_HEADERS.ci]!)).toMatchObject({
      provider: "github_actions",
      commitSha: "a1b2c3",
      branch: "main",
      runId: "42.1",
      job: "evals",
    });
  });

  /*
   * WHAT `detectCiMetadata` OFFERS IS NOT WHAT THE HEADER CARRIES.
   *
   * The detector returns GitHub's whole environment, three fields of which a
   * run row has no column for. The `/v1` boundary is documented and tested to
   * drop `repository`, `pullRequestNumber` and `workflow`, and the backend's
   * validator has no key for them either — so putting them on the wire buys
   * nothing and costs header budget, and an envelope over the cap is dropped
   * WHOLE. This is the test that says so, because "the type accepts it, so
   * send it" is the reasonable-sounding change that would undo it.
   */
  it("carries only the fields a run row can hold", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await makeClient(fetchMock, {
      launcher: { ...CLI_LAUNCHER },
      // Exactly what `detectCiMetadata` returns inside a PR-triggered job.
      ci: {
        provider: "github_actions",
        repository: "acme/widgets",
        commitSha: "a1b2c3",
        branch: "main",
        pullRequestNumber: 12,
        workflow: "CI",
        job: "evals",
        runUrl: "https://github.com/acme/widgets/actions/runs/42",
        runId: "42.1",
        repositoryUrl: "https://github.com/acme/widgets",
        prUrl: "https://github.com/acme/widgets/pull/12",
        branchUrl: "https://github.com/acme/widgets/tree/main",
      },
    }).createEvalRun({ projectId: "p1", body: { suiteId: "s1" } });

    // `toEqual`, not `toMatchObject`: the point is what is ABSENT.
    expect(JSON.parse(headersOf(fetchMock)[RUN_LAUNCH_HEADERS.ci]!)).toEqual({
      provider: "github_actions",
      commitSha: "a1b2c3",
      branch: "main",
      job: "evals",
      runUrl: "https://github.com/acme/widgets/actions/runs/42",
      runId: "42.1",
      repositoryUrl: "https://github.com/acme/widgets",
      prUrl: "https://github.com/acme/widgets/pull/12",
      branchUrl: "https://github.com/acme/widgets/tree/main",
    });
  });

  it("rides them on a grouped launch too", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await makeClient(fetchMock, {
      launcher: { ...CLI_LAUNCHER },
    }).createEvalRunGroup({ projectId: "p1", body: { suiteId: "s1" } });

    expect(headersOf(fetchMock)[RUN_LAUNCH_HEADERS.launcher]).toBeDefined();
  });

  it("rides them on a failed-cases rerun, and not on its preview", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    const client = makeClient(fetchMock, { launcher: { ...CLI_LAUNCHER } });

    await client.getEvalRunRerunPreview({ projectId: "p1", runId: "r1" });
    await client.rerunEvalRun({
      projectId: "p1",
      runId: "r1",
      scope: "failed_cases",
      notes: "flake check",
    });

    const [previewUrl, previewInit] = fetchMock.mock.calls[0];
    expect(String(previewUrl)).toBe(
      "https://api.example.com/api/v1/projects/p1/eval-runs/r1/rerun-preview"
    );
    expect(previewInit.method).toBe("GET");
    expect(headersOf(fetchMock, 0)).not.toHaveProperty(
      RUN_LAUNCH_HEADERS.launcher
    );

    const [rerunUrl, rerunInit] = fetchMock.mock.calls[1];
    expect(String(rerunUrl)).toBe(
      "https://api.example.com/api/v1/projects/p1/eval-runs/r1/rerun"
    );
    expect(rerunInit.method).toBe("POST");
    // The platform picks the cases: the body names the scope, never ids.
    expect(JSON.parse(rerunInit.body as string)).toEqual({
      scope: "failed_cases",
      notes: "flake check",
    });
    expect(headersOf(fetchMock, 1)[RUN_LAUNCH_HEADERS.launcher]).toBeDefined();
  });

  it("rides them on a conformance start, and not on its reads", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    const client = makeClient(fetchMock, { launcher: { ...CLI_LAUNCHER } });

    await client.startConformanceRun({ projectId: "p1", serverId: "s1" });
    await client.getConformanceRun({ projectId: "p1", runId: "r1" });

    expect(
      JSON.parse(headersOf(fetchMock, 0)[RUN_LAUNCH_HEADERS.launcher]!)
    ).toEqual(CLI_LAUNCHER);
    expect(headersOf(fetchMock, 1)).not.toHaveProperty(
      RUN_LAUNCH_HEADERS.launcher
    );
  });

  it("is absent from every call that is not a launch", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    const client = makeClient(fetchMock, { launcher: { ...CLI_LAUNCHER } });

    await client.getMe();
    await client.listEvalSuites({ projectId: "p1" });
    await client.updateEvalSuite({
      projectId: "p1",
      suiteId: "s1",
      body: { name: "x" },
    });

    for (let call = 0; call < 3; call += 1) {
      // A claim about a run's origin, on a request that creates no run, is a
      // claim about nothing — and one more header on every read.
      expect(headersOf(fetchMock, call)).not.toHaveProperty(
        RUN_LAUNCH_HEADERS.launcher
      );
    }
  });

  it("declares the client on every call for usage analytics, CI aside", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    const client = makeClient(fetchMock, {
      launcher: { ...CLI_LAUNCHER },
      ci: { provider: "github_actions", commitSha: "a1b2c3" },
    });

    await client.getMe();
    await client.createEvalRun({ projectId: "p1", body: { suiteId: "s1" } });

    for (let call = 0; call < 2; call += 1) {
      const headers = headersOf(fetchMock, call);
      expect(JSON.parse(headers[CLIENT_DECLARATION_HEADER]!)).toEqual({
        kind: "cli",
        client: "mcpjam-cli",
        version: "8.2.0",
      });
    }
    expect(headersOf(fetchMock, 0)).not.toHaveProperty(RUN_LAUNCH_HEADERS.ci);
  });

  it("escapes a non-ASCII launcher name so every request still sends", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    const client = makeClient(fetchMock, {
      launcher: { kind: "mcp", client: "クライアント 🚀", version: "1.0" },
    });

    await client.getMe();

    const headers = headersOf(fetchMock);
    // The native constructor throws on any code unit above U+00FF.
    const native = new Headers(headers);
    expect(JSON.parse(native.get(CLIENT_DECLARATION_HEADER)!)).toEqual({
      kind: "mcp",
      client: "クライアント 🚀",
      version: "1.0",
    });
  });

  it("sends nothing when the process declared nothing", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await makeClient(fetchMock).createEvalRun({
      projectId: "p1",
      body: { suiteId: "s1" },
    });

    const headers = headersOf(fetchMock);
    expect(headers).not.toHaveProperty(RUN_LAUNCH_HEADERS.launcher);
    expect(headers).not.toHaveProperty(RUN_LAUNCH_HEADERS.ci);
    expect(headers).not.toHaveProperty(CLIENT_DECLARATION_HEADER);
  });

  it("drops a kind outside the allowlist rather than refusing to construct", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await makeClient(fetchMock, {
      // `ui` is stamped by the platform; declaring it is restating a value the
      // client does not get to set.
      launcher: { kind: "ui" as never },
    }).createEvalRun({ projectId: "p1", body: { suiteId: "s1" } });

    // A label must never cost someone their run.
    expect(headersOf(fetchMock)).not.toHaveProperty(
      RUN_LAUNCH_HEADERS.launcher
    );
  });

  it("omits an all-empty CI envelope", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await makeClient(fetchMock, {
      ci: { provider: "   ", branch: "" },
    }).createEvalRun({ projectId: "p1", body: { suiteId: "s1" } });

    // `ciMetadata` present has to mean "this run came from CI", not "the
    // caller passed the option".
    expect(headersOf(fetchMock)).not.toHaveProperty(RUN_LAUNCH_HEADERS.ci);
  });

  it("cannot be overridden through extraHeaders", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await makeClient(fetchMock, {
      launcher: { ...CLI_LAUNCHER },
      extraHeaders: {
        [RUN_LAUNCH_HEADERS.launcher]: JSON.stringify({ kind: "mcp" }),
      },
    }).createEvalRun({ projectId: "p1", body: { suiteId: "s1" } });

    // `extraHeaders` is the edge-authenticator door. An edge credential must
    // not be able to relabel a run's origin on the way past.
    expect(
      JSON.parse(headersOf(fetchMock)[RUN_LAUNCH_HEADERS.launcher]!).kind
    ).toBe("cli");
  });

  it("trims an outsized client label rather than sending it", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    // An MCP caller's `user-agent` reaches this option verbatim.
    await makeClient(fetchMock, {
      launcher: { kind: "mcp", client: "x".repeat(4000) },
    }).createEvalRun({ projectId: "p1", body: { suiteId: "s1" } });

    const header = headersOf(fetchMock)[RUN_LAUNCH_HEADERS.launcher]!;
    // The API boundary would drop an oversized header harmlessly, but the
    // request crosses proxies and CDNs first, and those answer one with 431 or
    // 400 — losing the LAUNCH over a label. The kind survives; the label is
    // cut to the per-field cap the boundary applies anyway.
    expect(new TextEncoder().encode(header).length).toBeLessThanOrEqual(512);
    expect(JSON.parse(header)).toMatchObject({ kind: "mcp" });
    expect(JSON.parse(header).client.length).toBe(200);
  });

  it("omits a CI envelope that cannot be made to fit", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await makeClient(fetchMock, {
      ci: {
        provider: "y".repeat(600),
        branch: "y".repeat(600),
        commitSha: "y".repeat(600),
        runUrl: "y".repeat(600),
        job: "y".repeat(600),
      },
    }).createEvalRun({ projectId: "p1", body: { suiteId: "s1" } });

    // Per-field capping is not always enough — five capped fields still
    // exceed the envelope cap. Dropped whole, because half a CI envelope is
    // not a smaller truth, and the run still launches.
    expect(headersOf(fetchMock)).not.toHaveProperty(RUN_LAUNCH_HEADERS.ci);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
