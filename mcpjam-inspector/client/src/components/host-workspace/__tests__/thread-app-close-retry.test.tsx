import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThreadAppWorkspace } from "../ThreadAppPanel";
import { ThreadAppError } from "../thread-app-api";

const f = vi.hoisted(() => ({
  discover: vi.fn(),
  open: vi.fn(),
  invoke: vi.fn(),
  close: vi.fn(),
  log: vi.fn(),
}));
vi.mock("../extension-log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../extension-log")>()),
  logExtensionEvent: f.log,
}));
vi.mock("../thread-app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../thread-app-api")>()),
  createThreadAppApi: () => ({
    ...f,
    discoverServer: async (...args: unknown[]) => ({
      entries: await f.discover(...args),
      mentions: { available: false },
      mentionsReported: true,
    }),
  }),
}));
vi.mock("@mcpjam/widget-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/widget-react")>()),
  WidgetWorkspaceProvider: ({ children }: { children: ReactNode }) => children,
  WidgetWorkspaceSurfaceHost: () => null,
  useWidgetWorkspace: () => ({}),
  closeWorkspaceSurface: vi.fn(),
  useWidgetSurfaceAdmissionError: () => null,
}));
vi.mock("@/components/chat-v2/thread/mcp-apps/use-widget-host", () => ({
  useWidgetHost: () => ({}),
}));
vi.mock("@/components/tools/ResultsPanel", () => ({
  ResultsPanel: () => null,
}));
vi.mock("../server-settings-api", () => ({
  createServerSettingsApi: () => ({ discover: async () => false }),
}));

const scope = {
  projectId: "project",
  hostId: "client",
  threadId: "thread",
  pluginWorkspace: { version: 1 as const, workspaceId: "workspace" },
};
const servers = [{ serverId: "saved", name: "Saved server" }];
const declaration = { toolName: "app", title: "App", kind: "global" as const };
const first = {
  instanceToken: "first",
  instanceId: "first-instance",
  generation: 1,
  operationId: "first-operation",
};
const fresh = {
  instanceToken: "fresh",
  instanceId: "fresh-instance",
  generation: 1,
  operationId: "fresh-operation",
};
const rowOf = (result: { current: ReturnType<typeof useThreadAppWorkspace> }) =>
  result.current.apps[0];

describe("closing and retrying an App that failed to show", () => {
  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  beforeEach(() => {
    vi.resetAllMocks();
    f.discover.mockResolvedValue([declaration]);
    f.open.mockResolvedValueOnce(first).mockResolvedValueOnce(fresh);
    f.invoke.mockResolvedValue({ content: [] });
    f.close.mockResolvedValue(undefined);
  });

  it("closes the copy whose view failed to load, and the next open gets a fresh one", async () => {
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    // The view's admission failed after the App opened.
    act(() =>
      result.current.appPorts!.renderOutcome!(rowOf(result).key, "error"),
    );
    await act(async () => result.current.close(rowOf(result)));
    expect(f.close).toHaveBeenCalledWith(first, expect.any(AbortSignal));
    expect(result.current.apps).toHaveLength(0);
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.invoke).toHaveBeenLastCalledWith(
      fresh,
      expect.any(AbortSignal),
      expect.any(Function),
    );
  });

  it("Retry after the host refused the activation ends that copy and opens a fresh one", async () => {
    // The host's answer is recorded for this activation and would be replayed.
    f.invoke.mockRejectedValueOnce(new ThreadAppError("TOOL_CALL_FAILED"));
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(rowOf(result).status).toBe("error");
    expect(rowOf(result).retryable).toBe(true);
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.close).toHaveBeenCalledWith(first, expect.any(AbortSignal));
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.invoke).toHaveBeenLastCalledWith(
      fresh,
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(rowOf(result).status).toBe("live");
  });

  it("Retry after a lost response keeps the same activation (its receipt answers once)", async () => {
    f.invoke.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = renderHook(() => useThreadAppWorkspace(scope, servers));
    await act(async () => result.current.launch(servers[0], declaration));
    expect(rowOf(result).status).toBe("error");
    await act(async () => result.current.launch(servers[0], declaration));
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.close).not.toHaveBeenCalled();
    expect(f.invoke).toHaveBeenLastCalledWith(
      first,
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(rowOf(result).status).toBe("live");
  });
});
