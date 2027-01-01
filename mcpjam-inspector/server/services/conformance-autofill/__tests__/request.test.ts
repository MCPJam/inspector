import { describe, expect, it } from "vitest";
import { correctionRequest, inspectorRequest } from "../request";

describe("Inspector Autofill requests", () => {
  const request = { projectId: "project", serverName: "server" };
  it("keeps editable check inputs without copying the local auth token", () => {
    const probes = {
      logLevelOverride: { toolName: "log", level: "debug" },
      progressOnlyWhileInProgressProbe: null,
      insufficientScopeProbe: { toolName: "", scope: "reports" },
      promptOverrides: {
        "prompt-audio-data-base64": {
          promptName: "sound",
          arguments: { id: "a" },
        },
      },
      uiToolResultProbe: { toolName: "preview" },
      tasksOverrides: {
        "tasks-created-task-readable": {
          toolName: "task",
          arguments: { id: 1 },
        },
      },
      eventsInput: {
        profile: "draft",
        checkInputs: {
          "events-5": { enabled: true, trigger: { kind: "url" } },
        },
      },
    };
    expect(
      inspectorRequest.parse({
        ...request,
        probes,
        convexAuthToken: "local-auth",
      }),
    ).toEqual({
      ...request,
      probes,
      selection: {},
      version: "auto",
    });
    expect(correctionRequest.parse({ planId: "p", probes }).probes).toEqual(
      probes,
    );
  });

  it.each([
    { selection: { protocol: ["made-up"] } },
    { selection: { protocolAdvice: ["made-up"] } },
    { selection: { tasks: ["made-up"] } },
    { probes: { tasksOverrides: { wrong: { toolName: "task" } } } },
    { probes: { progressProbe: { toolName: "task", arguments: [] } } },
    { probes: { promptOverrides: { wrong: { promptName: "prompt" } } } },
    {
      probes: {
        eventsInput: { trigger: { kind: "url", url: "https://example.org" } },
      },
    },
    { probes: { eventsInput: { checkInputs: { wrong: { enabled: true } } } } },
    { probes: { madeUpProbe: null } },
    { eventCheckIds: ["made-up"] },
  ])("rejects invalid drafts %j", (value) => {
    expect(inspectorRequest.safeParse({ ...request, ...value }).success).toBe(
      false,
    );
  });
});
