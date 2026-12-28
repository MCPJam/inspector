import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  resolveStudyStage,
  useStudyStage,
  type StudyStageInput,
} from "../study-frame/use-study-stage";

const ready: StudyStageInput = {
  scenarioId: "sbx_1",
  introGate: { consentDeclined: false, showConsent: false, showAuthPanel: false },
  modelReady: true,
  checkingReachability: false,
  servers: [{ serverId: "srv_oauth", useOAuth: true }],
  authorizationRequirements: { srv_oauth: "required" },
};

describe("resolveStudyStage", () => {
  it("shows the session once nothing is pending", () => {
    expect(resolveStudyStage(ready)).toBe("session");
  });

  it("asks in today's order: notice, authorization, model, tools", () => {
    const everything: StudyStageInput = {
      ...ready,
      introGate: { consentDeclined: false, showConsent: true, showAuthPanel: true },
      modelReady: false,
      checkingReachability: true,
    };
    expect(resolveStudyStage(everything)).toBe("consent");
    expect(
      resolveStudyStage({
        ...everything,
        introGate: { ...everything.introGate, showConsent: false },
      }),
    ).toBe("server-sign-in");
    expect(
      resolveStudyStage({ ...everything, introGate: ready.introGate }),
    ).toBe("model-repair");
    expect(
      resolveStudyStage({ ...everything, introGate: ready.introGate, modelReady: true }),
    ).toBe("connecting");
  });

  it("shows Leave's answer over everything else", () => {
    expect(
      resolveStudyStage({
        ...ready,
        introGate: { consentDeclined: true, showConsent: false, showAuthPanel: true },
      }),
    ).toBe("left");
  });

  it("waits for the authorization probe on servers that may need sign-in", () => {
    expect(
      resolveStudyStage({ ...ready, authorizationRequirements: {} }),
    ).toBe("connecting");
    expect(
      resolveStudyStage({
        ...ready,
        authorizationRequirements: { srv_oauth: "checking" },
      }),
    ).toBe("connecting");
    expect(
      resolveStudyStage({
        ...ready,
        servers: [{ serverId: "srv_plain", useOAuth: false }],
        authorizationRequirements: {},
      }),
    ).toBe("session");
  });
});

describe("useStudyStage", () => {
  it("keeps the session once it starts, so a later 401 can't unmount the chat", () => {
    const { result, rerender } = renderHook(useStudyStage, { initialProps: ready });
    expect(result.current).toBe("session");

    rerender({
      ...ready,
      introGate: { ...ready.introGate, showAuthPanel: true },
      checkingReachability: true,
    });
    expect(result.current).toBe("session");
  });

  it("starts over for a study that went away and came back", () => {
    const { result, rerender } = renderHook(useStudyStage, { initialProps: ready });
    rerender({ ...ready, scenarioId: null });
    rerender({ ...ready, introGate: { ...ready.introGate, showAuthPanel: true } });
    expect(result.current).toBe("server-sign-in");
  });

  it("does not carry one study's start to another", () => {
    const { result, rerender } = renderHook(useStudyStage, { initialProps: ready });
    rerender({
      ...ready,
      scenarioId: "sbx_2",
      introGate: { ...ready.introGate, showConsent: true },
    });
    expect(result.current).toBe("consent");
  });
});
