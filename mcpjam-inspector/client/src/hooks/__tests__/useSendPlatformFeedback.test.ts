import { renderHook } from "@testing-library/react";
import { checkProperty } from "@mcpjam/testing/property";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { useSendPlatformFeedback } from "../useSendPlatformFeedback";

const { submit, detectPlatform } = vi.hoisted(() => ({
  submit: vi.fn(),
  detectPlatform: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
    expect(getFunctionName(ref)).toBe("platformFeedback:submit");
    return submit;
  },
}));
vi.mock("@/lib/PosthogUtils", () => ({ detectPlatform }));
afterEach(() => vi.unstubAllGlobals());

it("sends only the detected build alongside unchanged feedback and returns its receipt", async () => {
  const platforms = ["web", "npm", "docker", "mac", "win", "electron"];
  const receipt = { id: "fixture", receivedAt: 123, duplicate: false };
  submit.mockResolvedValue(receipt);
  const { result } = renderHook(useSendPlatformFeedback);
  const { saw } = await checkProperty(
    async (draw) => {
      const client = draw.pick(platforms);
      const version = draw.pick(["3.32.0", "3.32.1"]);
      detectPlatform.mockReturnValue(client);
      vi.stubGlobal("__APP_VERSION__", version);
      const input = {
        kind: "bug" as const,
        summary: "Private fixture",
        idempotencyKey: "one-dialog",
        ...(draw.pick([true, false]) ? { projectId: "fixture" } : {}),
      };
      draw.saw(client);
      expect(await result.current(input)).toBe(receipt);
      expect(submit).toHaveBeenLastCalledWith({
        ...input,
        source: "app",
        launcher: { kind: "app", client, version },
      });
    },
    { everyCase: true, maxCases: 24 },
  );
  for (const client of platforms) expect(saw[client]).toBe(4);
});
