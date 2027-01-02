import { describe, expect, it } from "vitest";
import { resolveClientSessionCapabilities } from "../capabilities";
import { clientSessionContractSuite } from "../contract-suite";
import { createFakeClientSession } from "../fake";

clientSessionContractSuite("in-memory client session", createFakeClientSession);

describe("client capabilities", () => {
  const input = {
    profile: {}, surface: "evals", approvalOrigin: "eval", driverAdmitted: false, status: "waiting",
    connected: { conversation: true, approvals: true, questions: true, plugins: true },
  } as const;

  it("requires a driver before unattended decisions can be answered", () => {
    const unattended = resolveClientSessionCapabilities(input);
    expect(unattended.answeredBy).toBe("nobody");
    expect(unattended.capabilities.approvals.available).toBe(false);
    const driven = resolveClientSessionCapabilities({ ...input, driverAdmitted: true });
    expect(driven.answeredBy).toBe("driver");
    expect(driven.capabilities.approvals.available).toBe(true);
  });

  it("uses the person in Playground and only exposes connected controls", () => {
    const interactive = resolveClientSessionCapabilities({ ...input, surface: "playground", approvalOrigin: "chat" });
    expect(interactive.answeredBy).toBe("person");
    expect(interactive.capabilities.questions.available).toBe(true);
    expect(interactive.capabilities.browser.available).toBe(false);
  });
});
