import { expect, it, vi } from "vitest";
import {
  TunnelAttempt,
  type TunnelEvent,
} from "@mcpjam/sdk/internal/telemetry";
import { authFetch } from "@/lib/session-token";
import { createServerTunnel } from "../mcp-tunnels-api";

vi.mock("@/lib/session-token", () => ({ authFetch: vi.fn() }));

it.each(["relay", "grant", "authorization", "private", undefined])(
  "reports a safe failure for %s",
  async (stage) => {
    vi.mocked(authFetch).mockResolvedValueOnce(
      Response.json(
        { error: "private", stage, code: "timeout" },
        { status: 500 },
      ),
    );
    const events: TunnelEvent[] = [];
    const attempt = new TunnelAttempt("ui", (event) => events.push(event));
    attempt.start();
    await expect(
      createServerTunnel("private", "private", attempt),
    ).rejects.toThrow("private");
    attempt.fail("request");
    expect(events.map((e) => e.outcome)).toEqual(["started", "failed"]);
    expect(events[1].tunnel_stage).toBe(
      !stage || stage === "private" ? "request" : stage,
    );
    expect(events[1].failure_code).toBe(
      stage === "relay" ? "timeout" : "failed",
    );
    expect(JSON.stringify(events)).not.toContain("private");
  },
);
