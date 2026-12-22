import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isMissingInputCheck,
  taskGroupFailure,
  type MCPTasksCheckId,
} from "@mcpjam/sdk/browser";
import { readStoredProbes, tasksRunOptions } from "../use-conformance-probes";
const run = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apis/mcp-conformance-api", () => ({ runTasksConformance: run }));
import { runTaskConformanceGroups } from "../run-task-conformance-groups";
function passed(ids: MCPTasksCheckId[]) {
  const result = taskGroupFailure(ids, "", "fixture");
  result.checks = result.checks.map((check) => ({
    ...check,
    status: "passed",
    skipReason: undefined,
    error: undefined,
  }));
  return { success: true, result };
}
beforeEach(() => {
  run.mockReset();
});
describe("Inspector Tasks group requests", () => {
  it.each(["", " \t "])(
"runs a blank pick %j an older build saved with the suite tool",
    async (toolName) => {
      const saved = {
        tasksProbe: { toolName: "suite-tool" },
        tasksOverrides: {
          "tasks-update-ack-shape": {
            toolName,
            inputResponses: { answer: true },
          },
        },
      };
      window.localStorage.setItem(
        "mcpjam.conformance.probes.v1:blank-test",
        JSON.stringify(saved),
      );
      const options = tasksRunOptions(readStoredProbes("blank-test"), {
        tasks: ["tasks-update-ack-shape", "tasks-ttl-shape"],
      });
      run.mockResolvedValue(
        passed(["tasks-update-ack-shape", "tasks-ttl-shape"]),
      );
      const result = await runTaskConformanceGroups(
        "blank-test",
        options,
        () => true,
      );
      // A Tasks row has no "Not set" while the suite tool is set, so the
      // blank pick reads as the suite tool and both checks run together.
      expect(run).toHaveBeenCalledExactlyOnceWith("blank-test", {
        checkIds: ["tasks-update-ack-shape", "tasks-ttl-shape"],
        readinessIds: undefined,
        toolName: "suite-tool",
      });
      expect(result?.checks.filter(isMissingInputCheck)).toHaveLength(0);
      expect(result?.outcome).toBe("passed");
      // Reading changes nothing saved.
      expect(
        JSON.parse(
          window.localStorage.getItem(
            "mcpjam.conformance.probes.v1:blank-test",
          ) ?? "null",
        ),
      ).toEqual(saved);
    },
  );
  it("makes no requests when every selected check has an empty custom tool", async () => {
    const result = await runTaskConformanceGroups(
      "server",
      {
        toolName: "suite-tool",
        checkIds: ["tasks-inline-result", "tasks-cancel-ack-shape"],
        checkOverrides: {
          "tasks-inline-result": { toolName: "" },
          "tasks-cancel-ack-shape": { toolName: " " },
        },
      },
      () => true,
    );
    expect(run).not.toHaveBeenCalled();
    expect(result?.checks).toHaveLength(2);
    expect(result?.checks.every(isMissingInputCheck)).toBe(true);
    expect(result?.outcome).toBe("incomplete");
  });
  it("keeps valid checks running with the default all-checks selection", async () => {
    run.mockImplementation(async (_server, group) => passed(group.checkIds));
    const result = await runTaskConformanceGroups(
      "server",
      {
        toolName: "suite-tool",
        checkOverrides: { "tasks-inline-result": { toolName: "" } },
      },
      () => true,
    );
    expect(run).toHaveBeenCalled();
    expect(
      run.mock.calls.every(
        ([, group]) => !group.checkIds.includes("tasks-inline-result"),
      ),
    ).toBe(true);
    expect(
      result?.checks.find((check) => check.id === "tasks-inline-result"),
    ).toMatchObject({ details: { missingInput: "tasksProbe" } });
  });
  it("excludes an unselected blank override from execution", async () => {
    run.mockResolvedValue(passed(["tasks-ttl-shape"]));
    const result = await runTaskConformanceGroups(
      "server",
      tasksRunOptions(
        {
          tasksProbe: { toolName: "suite-tool" },
          tasksOverrides: { "tasks-inline-result": { toolName: "" } },
        },
        { tasks: ["tasks-ttl-shape"] },
      ),
      () => true,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(result?.checks).toHaveLength(1);
    expect(result?.outcome).toBe("passed");
  });
  it("sends groups sequentially and retains passing checks after a request timeout", async () => {
    let finish: (value: ReturnType<typeof passed>) => void = () => {
      throw new Error("Request not started");
    };
    run
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("Hosted request timed out"));
    const promise = runTaskConformanceGroups(
      "server",
      {
        toolName: "default",
        checkIds: ["tasks-inline-result", "tasks-ttl-shape"],
        checkOverrides: { "tasks-ttl-shape": { toolName: "other" } },
      },
      () => true,
    );
    expect(run).toHaveBeenCalledTimes(1);
    finish(passed(["tasks-inline-result"]));
    const result = await promise;
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]?.[1].toolName).toBe("other");
    expect(result?.checks.map((check) => check.status)).toEqual([
      "passed",
      "skipped",
    ]);
    expect(result?.outcome).toBe("incomplete");
    expect(result?.checks[1]?.details?.toolName).toBe("other");
  });
  it("stops scheduling requests when the server or run changes", async () => {
    let active = true;
    run.mockImplementationOnce(async () => {
      active = false;
      return passed(["tasks-inline-result"]);
    });
    const result = await runTaskConformanceGroups(
      "server",
      {
        toolName: "job",
        checkIds: ["tasks-inline-result", "tasks-cancel-ack-shape"],
      },
      () => active,
    );
    expect(result).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

it("shares the shrinking total run budget across task groups", async () => {
  const controller = new AbortController();
  let remaining = 1000;
  run.mockImplementation(async (_server, group) => {
    remaining -= 400;
    return passed(group.checkIds);
  });
  await runTaskConformanceGroups(
    "server",
    {
      toolName: "first",
      checkIds: ["tasks-inline-result", "tasks-ttl-shape"],
      checkOverrides: { "tasks-ttl-shape": { toolName: "second" } },
    },
    () => true,
    () => ({
      runTimeoutSeconds: 1,
      remainingRunTimeoutMs: remaining,
      signal: controller.signal,
    }),
  );
  expect(
    run.mock.calls.map(([, group]) => group.remainingRunTimeoutMs),
  ).toEqual([1000, 600]);
  expect(
    run.mock.calls.every(([, group]) => group.signal === controller.signal),
  ).toBe(true);
});

it("does not start another group after the total deadline aborts", async ({ onTestFinished }) => {
  // Keep the last millisecond available until the first request triggers abort.
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => clock.mockRestore());
  const controller = new AbortController();
  run.mockImplementationOnce(async () => {
    controller.abort(new Error("Run timed out after 1 seconds"));
    throw controller.signal.reason;
  });
  const result = await runTaskConformanceGroups(
    "server",
    {
      toolName: "first",
      checkIds: ["tasks-inline-result", "tasks-ttl-shape"],
      checkOverrides: { "tasks-ttl-shape": { toolName: "second" } },
    },
    () => !controller.signal.aborted,
    () => ({
      runTimeoutSeconds: 1,
      remainingRunTimeoutMs: 1,
      signal: controller.signal,
    }),
  );
  expect(result).toBeUndefined();
  expect(run).toHaveBeenCalledTimes(1);
});

it("resumes the same task at the saved time and then starts the remaining group once",async()=>{
  vi.useFakeTimers();
  try {
    const options={toolName:"first",checkIds:["tasks-inline-result","tasks-ttl-shape"] as MCPTasksCheckId[],checkOverrides:{"tasks-ttl-shape":{toolName:"second"}}};
    const cursor={taskId:"same-task",wire:"extension" as const,nextPollAt:Date.now()+31000,parked:0,answered:[],timeline:[]};
    const partial=taskGroupFailure(["tasks-inline-result"],"pending","server");
    partial.nextPoll=cursor;
    const state={options,index:0,results:[],inFlight:false,partial,started:Date.now(),deadline:Date.now()+45000,seconds:45};
    run.mockImplementation(async (_server,group)=>passed(group.checkIds));
    const result=runTaskConformanceGroups("server",options,()=>true,()=>({runTimeoutSeconds:45,remainingRunTimeoutMs:state.deadline-Date.now()}),{state,save:async()=>undefined});
    await vi.advanceTimersByTimeAsync(30999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await result)?.passed).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0][1]).toMatchObject({taskStep:{resume:cursor},remainingRunTimeoutMs:14000});
    expect(run.mock.calls[1][1]).toMatchObject({toolName:"second",remainingRunTimeoutMs:14000});
  } finally {vi.useRealTimers();}
});
it("never replays a lost response",async()=>{
  const options={toolName:"create",checkIds:["tasks-inline-result"] as MCPTasksCheckId[]};
  const state={options,index:0,results:[],inFlight:true,started:Date.now(),deadline:Date.now()+10000,seconds:10};
  const result=await runTaskConformanceGroups("server",options,()=>true,()=>({runTimeoutSeconds:10}),{state,save:async()=>undefined});
  expect(run).not.toHaveBeenCalled();
  expect(result?.checks[0].skipReason).toBe("could-not-run");
});
