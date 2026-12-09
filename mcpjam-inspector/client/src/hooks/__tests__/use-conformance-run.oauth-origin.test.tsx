import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useConformanceRun } from "../use-conformance-run";
import type { ServerWithName } from "@/hooks/use-app-state";

const api = vi.hoisted(() => ({
  startOAuthConformance: vi.fn(),
  submitOAuthConformanceCode: vi.fn(),
  completeOAuthConformance: vi.fn(),
  cancelOAuthConformance: vi.fn(async () => ({ success: true })),
  runProtocolConformance: vi.fn(),
  runAppsConformance: vi.fn(),
  runTasksConformance: vi.fn(),
}));

vi.mock("@/lib/apis/conformance-connection-api", () => ({
  checkConformanceConnection: vi.fn(async (_name: string, version: string) => ({
    status: "ready",
    protocolVersion: version === "auto" ? "2026-07-28" : version,
  })),
}));

vi.mock("@/lib/apis/mcp-conformance-api", () => api);

vi.mock("@/components/oauth/utils", () => ({
  deriveOAuthProfileFromServer: () => ({
    serverUrl: "https://server.example/mcp",
    protocolVersion: undefined,
    registrationStrategy: undefined,
    clientId: "",
    clientSecret: "",
    scopes: "",
    customHeaders: [],
  }),
}));

const server = {
  name: "target",
  config: { url: new URL("https://server.example/mcp") },
} as unknown as ServerWithName;

/** Drive a run to the parked authorization step and open the popup. */
async function armOAuthListener() {
  const view = renderHook(() =>
    useConformanceRun({ server, deferOAuthAuthorization: true }),
  );

  await act(async () => {
    await view.result.current.runAll();
  });
  await waitFor(() =>
    expect(view.result.current.oauth.status).toBe("needs-authorization"),
  );

  act(() => view.result.current.authorizeOAuth());
  return view;
}

function postCallback(
  origin: string,
  data: Record<string, unknown> = {
    type: "OAUTH_CALLBACK",
    code: "injected-code",
    state: "s",
  },
) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin, data }));
  });
}

describe("useConformanceRun OAuth callback listener", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, "open").mockReturnValue(null);
    api.startOAuthConformance.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://idp.example/authorize?state=s",
    });
    api.submitOAuthConformanceCode.mockResolvedValue({ phase: "pending" });
    api.completeOAuthConformance.mockResolvedValue({ phase: "pending" });
    for (const suite of [
      api.runProtocolConformance,
      api.runAppsConformance,
      api.runTasksConformance,
    ]) {
      suite.mockResolvedValue({ summary: {} });
    }
  });

  it("ignores an authorization code posted from another origin", async () => {
    await armOAuthListener();

    postCallback("https://evil.example");

    expect(api.submitOAuthConformanceCode).not.toHaveBeenCalled();
  });

  it("accepts the code the same-origin callback page posts", async () => {
    await armOAuthListener();

    postCallback(window.location.origin, {
      type: "OAUTH_CALLBACK",
      code: "injected-code",
      state: "s",
      codeParameterCount: 2,
      stateParameterCount: 3,
    });

    await waitFor(() =>
      expect(api.submitOAuthConformanceCode).toHaveBeenCalledWith(
        expect.objectContaining({
          code: "injected-code",
          codeParameterCount: 2,
          stateParameterCount: 3,
        }),
        expect.objectContaining({
          signal: expect.any(AbortSignal),
        }),
      ),
    );
  });

  it("ignores a code whose state belongs to another sign-in", async () => {
    await armOAuthListener();

    postCallback(window.location.origin, {
      type: "OAUTH_CALLBACK",
      code: "other-code",
      state: "another-flow",
    });

    expect(api.submitOAuthConformanceCode).not.toHaveBeenCalled();
  });

  it("redeems only the first delivery of the code", async () => {
    await armOAuthListener();

    postCallback(window.location.origin);
    postCallback(window.location.origin);

    await waitFor(() =>
      expect(api.submitOAuthConformanceCode).toHaveBeenCalledTimes(1),
    );
  });

  it("ends the OAuth suite when the provider denies sign-in", async () => {
    const view = await armOAuthListener();

    postCallback(window.location.origin, {
      type: "OAUTH_CALLBACK",
      state: "s",
      error: "access_denied",
      errorDescription: "The user denied access",
    });

    await waitFor(() => expect(view.result.current.oauth.status).toBe("error"));
    // `iss` is unchecked on this side, so the provider's text never shows.
    expect(view.result.current.oauth.error).not.toContain("denied access");
    expect(api.submitOAuthConformanceCode).not.toHaveBeenCalled();
  });
});
