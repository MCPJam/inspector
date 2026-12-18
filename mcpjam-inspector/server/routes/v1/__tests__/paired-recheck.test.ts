import { MCPClientManager } from "@mcpjam/sdk";
import { expect, it, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import { bearerNow, type RunBearer } from "../../../utils/run-bearer.js";
import type { RoundLaunch } from "../../../services/evals/recorder.js";
import { previewCatalogHash } from "../climb-target.js";
import evals from "../evals.js";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  prepare: vi.fn(),
  renew: vi.fn(),
  launch: vi.fn(),
  query: vi.fn(),
  mutation: vi.fn(),
}));
vi.mock("../climb-launch.js", async (original) => ({
  ...(await original<typeof import("../climb-launch.js")>()),
  readRoundLaunch: mocks.launch,
}));
vi.mock("../../../services/evals/hosted-run-bearer.js", () => ({
  hostedRunBearer: mocks.renew,
}));
vi.mock("../../../services/evals/suite-account-choices.js", () => ({
  loadSuiteConnectionIdSets: async () => undefined,
  loadEvalRunAccountPlan: async () => null,
}));
vi.mock("../../shared/evals.js", async (original) => ({
  ...(await original<typeof import("../../shared/evals.js")>()),
  prepareEvalRun: mocks.prepare,
  createConvexClients: () => ({ convexClient: {} }),
}));
vi.mock("../../web/auth.js", async (original) => ({
  ...(await original<typeof import("../../web/auth.js")>()),
  createAuthorizedManager: mocks.open,
}));
vi.mock("../convex-client.js", () => ({
  createConvexClient: (identity: string) => ({
    query: (...args: unknown[]) => mocks.query(identity, ...args),
    mutation: (...args: unknown[]) => mocks.mutation(identity, ...args),
  }),
}));

const tools = [{ name: "search", annotations: { readOnlyHint: true } }];
const control = {
  kind: "preview",
  buildId: "one",
  serverId: "search",
  catalogHash: previewCatalogHash(tools),
};
const stop = vi.fn();
const current = vi.fn();
const disconnect = vi.fn();
const opened: string[] = [];
function launch() {
  const app = new Hono();
  app.route("/", evals);
  return app.request("/projects/p1/climbs/c1/launch", {
    method: "POST",
    headers: { Authorization: "Bearer initial" },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  opened.length = 0;
  current.mockReturnValue("initial");
  mocks.renew.mockResolvedValue({ current, stop });
  mocks.launch.mockResolvedValue({
    launch: {
      suiteId: "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx",
      serverIds: ["search"],
    },
    experiment: {
      climbId: "c1",
      mockServerId: "search",
      mockVersion: 0,
      kind: "baseline",
      removals: [],
      pair: {
        control,
        candidate: { ...control, buildId: "two", serverId: "second" },
        planHash: "plan",
      },
    },
    reviewed: { hostConfig: {}, caseIds: ["first"], repetitions: 2 },
    serverId: "search",
  });
  mocks.open.mockImplementation(async (_caller, identity: RunBearer) => {
    opened.push(bearerNow(identity));
    const manager = new MCPClientManager();
    return {
      manager: {
        disconnectAllServers: disconnect,
        listTools: async () => ({ tools }),
        restrictToolCalls: manager.restrictToolCalls.bind(manager),
        getInitializationInfo: () => ({ serverVersion: { version: "one" } }),
      },
    };
  });
  mocks.mutation.mockResolvedValue({ number: 1, ownsExecution: true });
});

it("uses the same renewed run for paired cell admission, fresh discovery and confirmation", async () => {
  mocks.prepare.mockImplementation(
    async (_manager, _request, round: RoundLaunch) => {
      const receipt = await round.register("r");
      return {
        runId: "r",
        suiteId: "s",
        execute: async () => {
          current.mockReturnValue("cell");
          await receipt.preflight!(
            { runId: "r", iterationId: "i" },
            new AbortController().signal,
          );
          current.mockReturnValue("fresh");
          await round.verifyFresh!(receipt.verifyCompletion!);
        },
      };
    },
  );
  const res = await launch();
  expect(res.status, await res.text()).toBe(202);
  await vi.waitFor(() => expect(disconnect).toHaveBeenCalledTimes(2));
  expect(opened).toEqual(["initial", "fresh"]);
  expect(mocks.query.mock.calls[0][0]).toBe("cell");
  expect(mocks.mutation.mock.calls.at(-1)?.[0]).toBe("fresh");
  expect(mocks.renew).toHaveBeenCalledWith(expect.anything(), "p1", "initial");
  expect(stop).toHaveBeenCalledTimes(1);
});

it("stops renewal when preparation fails before detach", async () => {
  mocks.prepare.mockRejectedValueOnce(new Error("refused"));
  expect((await launch()).ok).toBe(false);
  expect(disconnect).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
});

it("does not fall back to the launch token when renewal is refused", async () => {
  let refusal: unknown;
  mocks.prepare.mockImplementation(
    async (_manager, _request, round: RoundLaunch) => {
      const receipt = await round.register("r");
      return {
        runId: "r",
        suiteId: "s",
        execute: async () => {
          current.mockImplementation(() => {
            throw new Error("renewal refused");
          });
          try {
            await round.verifyFresh!(receipt.verifyCompletion!);
          } catch (error) {
            refusal = error;
          }
        },
      };
    },
  );
  expect((await launch()).status).toBe(202);
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(refusal).toEqual(new Error("renewal refused"));
  expect(opened).toEqual(["initial"]);
  expect(mocks.mutation).toHaveBeenCalledOnce();
});

it("closes the replay without executing or opening a second connection", async () => {
  const execute = vi.fn();
  mocks.prepare.mockResolvedValueOnce({
    runId: "r",
    suiteId: "s",
    deduped: true,
    execute,
  });
  expect((await launch()).status).toBe(202);
  expect(execute).not.toHaveBeenCalled();
  expect(opened).toEqual(["initial"]);
  expect(stop).toHaveBeenCalledOnce();
});
