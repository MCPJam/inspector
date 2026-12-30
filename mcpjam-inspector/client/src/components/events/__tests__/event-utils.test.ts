import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import type { EventsSubscriptionView } from "@/shared/events-api";
import { errorMessage, localWebhookFailure } from "../event-utils";

const REFUSAL =
  "flight.status_changed is already subscribed under MCPJam (built-in) with the same arguments. Remove that subscription in the Events tab, then subscribe again.";

describe("errorMessage", () => {
  it("shows a backend refusal's own sentence, not Convex's wrapper", () => {
    const refused = new ConvexError({ code: "CONFLICT", message: REFUSAL });
    refused.message =
      "[CONVEX M(eventSubscriptions:create)] [Request ID: abc123] Server Error";
    expect(errorMessage(refused, "Could not subscribe. Try again.")).toBe(
      REFUSAL,
    );
  });

  it("keeps other errors' messages, and falls back when there is none", () => {
    expect(
      errorMessage(
        new Error("Reconnect the server before connecting an event."),
        "x",
      ),
    ).toBe("Reconnect the server before connecting an event.");
    expect(errorMessage(undefined, "Could not subscribe. Try again.")).toBe(
      "Could not subscribe. Try again.",
    );
  });
});

describe("localWebhookFailure", () => {
  const failing = (kind: string) =>
    localWebhookFailure({
      lastError: { kind, message: "", at: 0, retryable: true },
    } as EventsSubscriptionView);

  it("blames MCPJam's inbox, not the server, when the inbox failed", () => {
    expect(failing("callback_mcpjam_unavailable")).toBe(
      "Couldn't reach MCPJam's webhook inbox. Check your internet connection. MCPJam will retry automatically.",
    );
    expect(failing("callback_mcpjam_sign_in")).toMatch(/^Your MCPJam sign-in has expired\./);
    expect(failing("transient")).toMatch(/^The server couldn't deliver/);
  });
});
