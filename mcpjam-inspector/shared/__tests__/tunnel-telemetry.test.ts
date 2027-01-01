import { expect, it, vi } from "vitest";
import { TunnelAttempt } from "@mcpjam/sdk/internal/telemetry";
import { relayAttemptId } from "../../server/routes/relay-event-metadata";
import { applyEventPolicy } from "../../server/routes/relay-privacy";
import { CONSERVATIVE_TELEMETRY_POLICY } from "../telemetry-privacy";

function throughRelay(properties: Record<string, unknown>) {
  return applyEventPolicy(
    {
      event: "tunnel_lifecycle",
      properties: {
        environment: "production",
        server_id: "private",
        $current_url: "https://private",
        ...properties,
      },
    },
    CONSERVATIVE_TELEMETRY_POLICY,
    null,
  );
}

it("keeps the same opaque ID for start and failure without sending client text", () => {
  const capture = vi.fn();
  const attempt = new TunnelAttempt("ui", capture);
  attempt.start();
  attempt.fail("relay", "timeout");
  const [start, failed] = capture.mock.calls.map(([payload]) =>
    throughRelay(payload),
  );
  const id = relayAttemptId(capture.mock.calls[0][0].attempt_id);
  expect(id).toMatch(/^[a-f0-9]{32}$/);
  expect(start).toMatchObject({
    properties: { attempt_id: id, outcome: "started" },
  });
  expect(failed).toMatchObject({
    properties: {
      attempt_id: id,
      tunnel_surface: "ui",
      tunnel_stage: "relay",
      outcome: "failed",
      failure_code: "timeout",
      environment: "production",
    },
  });
  expect(JSON.stringify([start, failed])).not.toContain(
    capture.mock.calls[0][0].attempt_id,
  );
  expect(JSON.stringify([start, failed])).not.toContain("private");
});

it.each([
  "attempt_id",
  "tunnel_surface",
  "outcome",
  "tunnel_stage",
  "failure_code",
])("drops an invalid %s", (field) => {
  expect(
    throughRelay({
      attempt_id: "a".repeat(32),
      tunnel_surface: "ui",
      outcome: "failed",
      tunnel_stage: "relay",
      failure_code: "timeout",
      [field]: "private",
    }),
  ).toBeNull();
});
