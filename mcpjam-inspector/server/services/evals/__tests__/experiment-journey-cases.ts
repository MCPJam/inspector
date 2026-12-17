import {
  runBoundedExperimentCell,
  type ExperimentCellReceipt,
} from "../experiment-journey.js";
import {
  journeyScopeCheck,
  journeyStepFields,
  type JourneySlot,
} from "../journey-dispatch.js";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { DriveHostedEvalTurnParams } from "../drive-hosted-eval-turn.js";
import type { RunAssistantTurnOptions } from "../../../utils/assistant-turn.js";

export function registerExperimentTests(
  params: (
    overrides: Partial<DriveHostedEvalTurnParams>,
  ) => DriveHostedEvalTurnParams,
  runAssistantTurnMock: Mock,
) {
  function experimentCell(kind: "baseline" | "change" = "baseline") {
    const runId = kind + "-run";
    const iterationId = kind + "-iteration";
    const experiment = {
      kind,
      number: kind === "baseline" ? 1 : 2,
      requestKey: kind + "-key",
      mockServerId: kind + "-target",
      pair: {
        planHash: "plan",
        controlRunId: kind === "change" ? "baseline-run" : undefined,
      },
    };
    const cell: ExperimentCellReceipt = {
      number: experiment.number,
      kind,
      serverId: experiment.mockServerId,
      modelId: "anthropic/m",
      launch: {
        runId,
        iterationId,
        requestKey: experiment.requestKey,
        planHash: "plan",
        inputHash: kind + "-input",
        cellIndex: 3,
        pinIndex: 0,
        pins: [{ testCaseId: "case", evalScenarioRevisionId: "rev" }],
      },
      prompts: ["Find a chair"],
      caps: { maxSteps: 2, maxOutputTokens: 512 },
      snapshot: {
        prefix: ["Find a chair"],
        revisionId: "rev",
        revision: 1,
        system: "Check stock",
        personaModel: "openai/gpt-5.6-luna",
        maxOutputTokens: 128,
        maxTurns: 1,
        turnMicros: 20,
        totalMicros: 20,
      },
    };
    const controller = new AbortController();
    const preflight = vi.fn(async () => cell);
    const options = {
      recorder: { runId, experiment },
      iterationId,
      ownsExecution: true,
      ctx: params({}),
      signal: controller.signal,
      preflight,
    };
    const calls: JourneySlot[] = [];
    runAssistantTurnMock.mockImplementation(
      async (input: RunAssistantTurnOptions) => {
        const fields = input.extraBodyFields;
        const check = journeyScopeCheck(fields);
        if (!check) throw Error("Missing scope check");
        await check();
        const slot = journeyStepFields(fields, 0)?.evalAttempt;
        if (!slot) throw Error("Missing slot");
        calls.push(slot);
        const content = ["Oak chair", "In stock? <END_SESSION>", "Yes"][
          calls.length - 1
        ];
        const newMessages = [{ role: "assistant", content }];
        return {
          messages: [...input.messages, ...newMessages],
          newMessages,
          usage: {},
          turnResult: { state: "finished", dispatch: "not-started" },
          turnTrace: { spans: [] },
        };
      },
    );
    return { controller, options, cell, calls };
  }

  describe("registered Experiment cells", () => {
    beforeEach(() => {
      runAssistantTurnMock.mockReset();
    });
    it.each(["baseline", "change"] as const)(
      "records only actual %s messages under the held cell",
      async (kind) => {
        const { options, cell, calls } = experimentCell(kind);
        const result = await runBoundedExperimentCell(options);
        expect(options.preflight).toHaveBeenCalledTimes(5);
        expect(options.preflight).toHaveBeenCalledWith(
          { runId: cell.launch.runId, iterationId: cell.launch.iterationId },
          options.signal,
        );
        const {
          runId,
          iterationId,
          planHash,
          inputHash,
          requestKey,
          cellIndex,
        } = cell.launch;
        const identity = {
          runId,
          iterationId,
          planHash,
          inputHash,
          requestKey,
          cellIndex,
        };
        expect(calls).toEqual([
          { ...identity, phase: "fixed", turn: 0, step: 0 },
          { ...identity, phase: "simulation", turn: 0, step: 0 },
          { ...identity, phase: "simulation", turn: 0, step: 1 },
        ]);
        expect(result).toHaveProperty(
          "transcript",
          options.ctx.acc.traceMessageHistory,
        );
        expect(options.ctx.acc.messageHistory.map((m) => m.content)).toEqual([
          "Find a chair",
          "Oak chair",
          "In stock?",
          "Yes",
        ]);
      },
    );
    it("does not execute or check scope on replay", async () => {
      const { options } = experimentCell();
      expect(
        await runBoundedExperimentCell({ ...options, ownsExecution: false }),
      ).toEqual({ reason: "replay" });
      expect(options.preflight).not.toHaveBeenCalled();
      expect(runAssistantTurnMock).not.toHaveBeenCalled();
    });
    it("requires a previous control for change and rejects crossed iterations", async () => {
      const { options, cell } = experimentCell("change");
      options.recorder.experiment.pair.controlRunId = undefined;
      await expect(runBoundedExperimentCell(options)).rejects.toThrow(/round/);
      options.recorder.experiment.pair.controlRunId = "baseline-run";
      cell.launch.iterationId = "other";
      await expect(runBoundedExperimentCell(options)).rejects.toThrow(/round/);
      expect(runAssistantTurnMock).not.toHaveBeenCalled();
    });
    it("stops before the persona when the target changes", async () => {
      const { options, cell, calls } = experimentCell();
      options.preflight
        .mockResolvedValueOnce(cell)
        .mockResolvedValueOnce(cell)
        .mockResolvedValue({ ...cell, serverId: "other" });
      await expect(runBoundedExperimentCell(options)).rejects.toThrow(/round/);
      expect(calls).toHaveLength(1);
    });
    it("does not complete a fixed run if scope is lost after dispatch", async () => {
      const { options, cell, calls } = experimentCell();
      delete cell.snapshot;
      options.preflight
        .mockResolvedValueOnce(cell)
        .mockResolvedValueOnce(cell)
        .mockRejectedValue(Error("Scope revoked"));
      await expect(runBoundedExperimentCell(options)).rejects.toThrow(
        "Scope revoked",
      );
      expect(calls).toHaveLength(1);
    });
    it("cancels while preflight is in flight", async () => {
      const { options, controller, cell } = experimentCell();
      options.preflight.mockImplementationOnce(async () => {
        controller.abort();
        return cell;
      });
      await expect(runBoundedExperimentCell(options)).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(runAssistantTurnMock).not.toHaveBeenCalled();
    });
  });
}
