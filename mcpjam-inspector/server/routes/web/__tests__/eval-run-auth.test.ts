import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const prepareEvalRunBearerMock = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => "renewed-token"),
);

vi.mock("../../../services/evals/request-run-bearer.js", () => ({
  prepareEvalRunBearer: (...args: unknown[]) =>
    prepareEvalRunBearerMock(...args),
}));

import { prepareWebEvalRunBearer } from "../eval-run-auth.js";
import { createSwitchableRunBearer } from "../../../utils/run-bearer.js";

describe("prepareWebEvalRunBearer detached-origin opt-in", () => {
  beforeEach(() => {
    prepareEvalRunBearerMock.mockClear();
  });

  async function prepare(
    authMethod: "authkit_jwt" | "workos_api_key" | "guest",
    guestId?: string,
  ) {
    const app = new Hono();
    app.get("/", async (c) => {
      c.set("authMethod", authMethod);
      if (guestId) c.set("guestId", guestId);
      await prepareWebEvalRunBearer(
        c,
        "project-1",
        "original-token",
        createSwitchableRunBearer("original-token"),
      );
      return c.text("ok");
    });
    await expect(app.request("http://localhost/")).resolves.toHaveProperty(
      "status",
      200,
    );
    return prepareEvalRunBearerMock.mock.calls[0];
  }

  it("opts in only for a verified browser session", async () => {
    await prepare("authkit_jwt");
    expect(prepareEvalRunBearerMock).toHaveBeenCalledWith(
      expect.anything(),
      "project-1",
      "original-token",
      {
        includeDetachedRunOrigin: true,
        retryWhenSessionListUnavailable: true,
      },
    );
  });

  it.each([
    ["workos_api_key", undefined],
    ["guest", "guest-1"],
  ] as const)("preserves %s callers without detached origin", async (authMethod, guestId) => {
    await prepare(authMethod, guestId);
    expect(prepareEvalRunBearerMock).toHaveBeenCalledWith(
      expect.anything(),
      "project-1",
      "original-token",
      {
        includeDetachedRunOrigin: false,
        retryWhenSessionListUnavailable: authMethod !== "guest",
      },
    );
  });
});
