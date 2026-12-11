import { describe, expect, it } from "vitest";
import { WebRouteError } from "../../../routes/web/errors.js";
import { appMessageAtTurnFromBody } from "../app-message-at-turn-body.js";

describe("appMessageAtTurnFromBody", () => {
  it("is absent when the request carries none", () => {
    expect(appMessageAtTurnFromBody(undefined)).toBeUndefined();
    expect(appMessageAtTurnFromBody(null)).toBeUndefined();
  });

  it("keeps the record's fields and leaves everything else behind", () => {
    expect(
      appMessageAtTurnFromBody({
        toolCallId: "toolu_open",
        toolName: "create_view",
        serverId: "srv_1",
        text: "Explain this",
      }),
    ).toEqual({
      toolCallId: "toolu_open",
      toolName: "create_view",
      serverId: "srv_1",
    });
  });

  it("answers 400 for a malformed record", () => {
    for (const value of [{ toolName: "x" }, { toolCallId: "" }, "toolu_1"]) {
      let thrown: unknown;
      try {
        appMessageAtTurnFromBody(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(WebRouteError);
      expect((thrown as WebRouteError).status).toBe(400);
    }
  });
});
