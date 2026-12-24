export * from "./metadata.js";
export * from "./shapes.js";
export * from "./evidence.js";
import { captureConformanceRun } from "../telemetry.js";
import { normalizeMCPTasksConformanceConfig } from "./validation.js";
import { planTasksConformance } from "./plan.js";
import { setTimeout as delay } from "node:timers/promises";
import {
  combineTaskSteps,
  unfinishedTaskChecks,
  mergeTasksConformanceResults,
} from "./report.js";
import { TaskGroupRunner } from "./group-runner.js";
import {
  MCP_TASKS_CHECK_IDS,
  type TaskPollCursor,
  type MCPTasksConformanceConfig,
  type MCPTasksConformanceResult,
  type NormalizedMCPTasksConformanceConfig,
} from "./types.js";
export class MCPTasksConformanceTest {
  private readonly config: NormalizedMCPTasksConformanceConfig;
  private readonly suppressTelemetry: boolean;
  constructor(config: MCPTasksConformanceConfig) {
    this.config = normalizeMCPTasksConformanceConfig(config);
    // The normalized config drops it, so read it from the caller's config.
    this.suppressTelemetry = config.__suppressTelemetry === true;
  }
  private groupConfig(group: ReturnType<typeof planTasksConformance>[number]) {
    return {
      ...this.config,
      toolName: undefined,
      toolArguments: undefined,
      inputResponses: undefined,
      checkOverrides: undefined,
      ...group,
    };
  }
  /** Inspect one group until its next scheduled read, closing this connection. */
  async runStep(
    resume?: TaskPollCursor,
    onCreated?: (task: Pick<TaskPollCursor, "taskId" | "wire">) => void
  ): Promise<MCPTasksConformanceResult> {
    const groups = planTasksConformance(this.config);
    if (groups.length !== 1) throw new Error("Expected one Tasks check group");
    const runner = new TaskGroupRunner(this.groupConfig(groups[0]));
    runner.step = { resume, onCreated };
    return runner.run();
  }
  async run(
    progress?: (partial: MCPTasksConformanceResult) => void
  ): Promise<MCPTasksConformanceResult> {
    if (!this.suppressTelemetry)
      void captureConformanceRun("sdk", { suite: "tasks", mode: "single" });
    const started = Date.now();
    const results: MCPTasksConformanceResult[] = [];
    for (const group of planTasksConformance(this.config)) {
      this.config.signal?.throwIfAborted();
      const config = this.groupConfig(group);
      if (!progress) {
        results.push(await new TaskGroupRunner(config).run());
        continue;
      }
      const until = Date.now() + config.pollTimeoutMs;
      let partial: MCPTasksConformanceResult | undefined;
      do {
        config.signal?.throwIfAborted();
        const runner = new TaskGroupRunner(config);
        // Stdio tasks belong to the child process. Keep it alive for the entire group.
        if (!("command" in config.serverConfig))
          runner.step = { resume: partial?.nextPoll };
        partial = combineTaskSteps(partial, await runner.run(), group.checkIds);
        progress(
          unfinishedTaskChecks(
            [...results, partial],
            this.config.checkIds ?? MCP_TASKS_CHECK_IDS,
            partial.target,
            "Run timed out before this check finished.",
            Date.now() - started
          )
        );
        if (!partial.nextPoll) break;
        await delay(
          Math.max(
            0,
            Math.min(until, partial.nextPoll.nextPollAt) - Date.now()
          ),
          undefined,
          { signal: config.signal }
        );
      } while (Date.now() < until);
      results.push(partial);
    }
    this.config.signal?.throwIfAborted();
    return mergeTasksConformanceResults(
      results,
      this.config.checkIds ?? MCP_TASKS_CHECK_IDS,
      Date.now() - started
    );
  }
}
