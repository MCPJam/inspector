import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import {
  assertGoalJudgeRequestFits,
  goalJudgeArtifactTokenUpperBound,
  prepareJudgeRequest,
  type JudgeIterationInput,
} from "../src/contract/goal-completion.js";

it("fits successful poll text without losing errors, status, arguments or screenshots", async () => {
  await checkProperty(
    (draw) => {
      const count = draw.pick([13, 19]);
      const widget = draw.pick([true, false]);
      const screenshots = draw.pick([3, 0]);
      const payload = draw.pick(["界🙂<", "poll ", 'a"b']).repeat(3500);
      const calls = Array.from({ length: count }, (_, index) => ({
        name: "poll",
        args: { index },
        ok: index !== 0,
        result: {
          isError: index === 0,
          structuredContent: {
            error: index === 0,
            status:
              index === 0 ? "error" : index === count - 1 ? "done" : "running",
          },
          content: [
            {
              type: "text",
              text: index === 0 ? "retry later" : "A" + payload + "Z",
            },
          ],
        },
      }));
      const artifacts = Array.from({ length: screenshots }, (_, index) => ({
        sourceId: String(index),
        modality: "image" as const,
        mediaType: "image/png",
        data: "YQ==",
      }));
      const messages = widget
        ? []
        : calls.map((call, i) => ({
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolName: call.name,
                toolCallId: String(i),
                isError: !call.ok,
                content: call.result.content,
              },
            ],
          }));
      const trace = {
        messages,
        browserInteractionSteps: widget ? [{ widgetToolCalls: calls }] : [],
        widgetRenderObservations: artifacts.map(({ sourceId }) => ({
          screenshotBlobId: sourceId,
        })),
      };
      const source: JudgeIterationInput = {
        caseKey: "poll",
        gradingKey: "grade",
        query: "Check progress",
        title: "Poll",
        evidence: { version: 1, trace, artifacts },
      };
      const original = JSON.stringify(source);
      const limits = {
        contextWindowTokens: 56000,
        outputTokens: 4096,
        supportedModalities: ["image"] as const,
        artifactInputTokens: goalJudgeArtifactTokenUpperBound(
          "openai/gpt-5.4-mini",
          artifacts
        ),
      };
      const { input, request } = prepareJudgeRequest(source, limits, 0.7);
      assertGoalJudgeRequestFits(request, limits);
      expect(JSON.stringify(source)).toBe(original);
      expect(input.evidence.artifacts).toEqual(artifacts);
      expect(request.manifest.screenshotCount).toBe(screenshots);
      expect(request.manifest.changes?.length).toBeGreaterThan(0);
      const sent = input.evidence.trace as typeof trace;
      if (widget) {
        const fitted = sent.browserInteractionSteps[0]!.widgetToolCalls;
        expect(fitted[0]).toEqual(calls[0]);
        expect(
          fitted.map(({ args, ok, result }) => [
            args,
            ok,
            result.structuredContent,
          ])
        ).toEqual(
          calls.map(({ args, ok, result }) => [
            args,
            ok,
            result.structuredContent,
          ])
        );
      } else {
        expect(sent.messages[0]).toEqual(messages[0]);
      }
    },
    { everyCase: true, maxCases: 24 }
  );
});
