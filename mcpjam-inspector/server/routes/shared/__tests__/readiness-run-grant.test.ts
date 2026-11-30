import { describe, expect, it, vi } from "vitest";
import type { ConvexHttpClient } from "convex/browser";
import { bindRelease } from "../../../services/run-tokens.js";
import {
  startHostedReadinessRun,
  type StartHostedReadinessRunInput,
} from "../readiness-runs.js";

/** A reviewer authorizer holding a background grant, as `reviewerAuthorizerFor` returns one. */
function authorizerWithGrant() {
  const release = vi.fn(async () => {});
  const authorizeReviewer = bindRelease(
    vi.fn(async () => ({}) as never),
    release,
  );
  return { authorizeReviewer, release };
}

function input(
  overrides: Partial<StartHostedReadinessRunInput>,
): StartHostedReadinessRunInput {
  return {
    convex: {
      mutation: vi.fn(async () => ({
        runId: "run_1",
        jobId: "job_1",
        reused: true,
      })),
      query: vi.fn(async () => ({ status: "completed" })),
    } as unknown as ConvexHttpClient,
    projectId: "project_1",
    serverId: "server_1",
    publisher: "claude",
    includeLlmObservations: false,
    authorized: {
      serverConfig: {
        transportType: "http",
        url: "https://mcp.example.com/mcp",
      },
    } as never,
    translateError: (error) => error as Error,
    ...overrides,
  };
}

describe("a readiness start whose reviewer authorizer holds a grant", () => {
  it("ends the grant when a replay starts no execution", async () => {
    const { authorizeReviewer, release } = authorizerWithGrant();
    const receipt = await startHostedReadinessRun(input({ authorizeReviewer }));
    expect(receipt.deduped).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });

  it("ends the grant when the start is refused", async () => {
    const { authorizeReviewer, release } = authorizerWithGrant();
    await expect(
      startHostedReadinessRun(
        input({
          authorizeReviewer,
          authorized: { serverConfig: { transportType: "stdio" } } as never,
        }),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(release).toHaveBeenCalledOnce();
  });
});
