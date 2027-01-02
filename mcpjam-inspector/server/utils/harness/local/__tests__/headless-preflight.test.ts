import { expect, it, vi } from "vitest";
import { checkHeadlessLocalHarness } from "../headless-preflight.js";
import { localVenueMachineRefusal } from "../run-resources.js";

vi.mock("../run-resources.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../run-resources.js")>()),
  localVenueMachineRefusal: vi.fn(),
}));

it.each([
  ["not-released", "isn't available to run locally yet"],
  ["hosted-server", "hosted server"],
  ["unsupported-platform", "operating system or processor"],
] as const)("explains %s before checking account access", async (reason, message) => {
  vi.mocked(localVenueMachineRefusal).mockReturnValueOnce(reason);
  await expect(checkHeadlessLocalHarness({
    harness: "claude-code",
    projectId: "project",
    subject: "member",
  })).resolves.toMatchObject({
    ok: false,
    reason: "machine",
    message: expect.stringContaining(message),
  });
});
