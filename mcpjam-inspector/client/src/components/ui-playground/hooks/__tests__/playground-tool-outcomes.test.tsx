import { checkProperty } from "@mcpjam/testing/property";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setApiContext } from "@/lib/apis/web/context";
import { buildPlaygroundUiTools } from "@/lib/webmcp/groups/playground";
import type { NativeToolDescriptor } from "@/lib/webmcp/native-model-context";
import { startNativeUiToolPublisher } from "@/lib/webmcp/native-tool-publisher";
import { useUiToolsRegistry } from "@/lib/webmcp/ui-tools-registry";
import { rebuildStrictPostHogEvent } from "@/shared/strict-posthog";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { useUIPlaygroundStore } from "@/stores/ui-playground-store";
import { createServer } from "@/test/factories";
import { usePlaygroundState } from "../use-playground-state";

const { track, mode } = vi.hoisted(() => ({
  track: vi.fn(),
  mode: { hosted: true },
}));
vi.mock("@/lib/analytics", () => ({ track }));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<typeof import("@/lib/config")>()),
  get HOSTED_MODE() {
    return mode.hosted;
  },
}));
vi.mock("@/lib/apis/web/api-authorization", () => ({
  getApiAuthorizationHeader: async () => null,
}));
vi.mock("@/lib/local-mcp-bearer", () => ({
  localMcpAuthorizationHeader: async () => null,
}));
vi.mock("@/lib/error-reporting", () => ({
  reportPossiblyOurFailure: vi.fn(),
  reportCaught: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
  useAction: () => vi.fn(),
  useConvex: () => ({}),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
}));
vi.mock("@/lib/apis/mcp-tools-api", async (original) => ({
  ...(await original<typeof import("@/lib/apis/mcp-tools-api")>()),
  listTools: async () => ({
    tools: [
      { name: "private-tool", inputSchema: { type: "object", properties: {} } },
    ],
  }),
}));

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <PreferencesStoreProvider themeMode="light" themePreset="default">
      <SidebarProvider>{children}</SidebarProvider>
    </PreferencesStoreProvider>
  );
}

afterEach(() => {
  setApiContext(null);
  vi.unstubAllGlobals();
  track.mockClear();
  useUIPlaygroundStore.getState().reset();
});

const args = {
  serverName: "private-server",
  toolName: "private-tool",
  parameters: { input: "private-input" },
};
const context = {
  projectId: "private-project",
  serverIdsByName: { [args.serverName]: "private-id" },
};
function mount() {
  setApiContext(context);
  const server = createServer({
    name: args.serverName,
    connectionStatus: "connected",
  });
  const options = {
    serverName: server.name,
    servers: { [server.name]: server },
    serverConfig: server.config,
  };
  return renderHook(() => usePlaygroundState(options), { wrapper });
}

const requests = () =>
  track.mock.calls.filter(([name]) => name.startsWith("tool_request_"));

it.each([true, false])(
  "pairs native ui_execute_tool through the registered Playground command (hosted=%s)",
  async (hosted) => {
    mode.hosted = hosted;
    const post = vi.fn(async () =>
      Response.json({
        status: "completed",
        result: { content: [{ type: "text", text: "private-output" }] },
      }),
    );
    vi.stubGlobal("fetch", post);
    const tools = new Map<string, NativeToolDescriptor>();
    const previous = Object.getOwnPropertyDescriptor(document, "modelContext");
    Object.defineProperty(document, "modelContext", {
      configurable: true,
      value: {
        registerTool(tool: NativeToolDescriptor) {
          tools.set(tool.name, tool);
        },
      },
    });
    const unregister = buildPlaygroundUiTools()
      .filter(({ name }) =>
        ["ui_execute_tool", "ui_select_tool"].includes(name),
      )
      .map((def) =>
        useUiToolsRegistry.getState().registerUiTool(def, { scope: "global" }),
      );
    const publisher = startNativeUiToolPublisher();
    try {
      mount();
      await publisher.whenSettled();
      await waitFor(() =>
        expect(
          useUIPlaygroundStore.getState().tools[args.toolName],
        ).toBeDefined(),
      );
      await act(async () => {
        await tools.get("ui_select_tool")!.execute(args);
      });
      expect(requests()).toEqual([]);
      track.mockClear();
      await act(async () => {
        const response = await tools.get("ui_execute_tool")!.execute(args);
        expect(JSON.stringify(response)).toContain("private-output");
      });
      expect(post).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledWith(
        hosted ? "/api/web/tools/execute" : "/api/mcp/tools/execute",
        expect.anything(),
      );
      expect(
        track.mock.calls.filter(
          ([name]) => name === "ui_tool_native_call_completed",
        ),
      ).toHaveLength(1);
      const source = { location: "ui_playground", invocation: "command" };
      expect(requests()).toEqual([
        ["tool_request_started", source],
        [
          "tool_request_outcome",
          {
            ...source,
            outcome: "finished",
            reason: "none",
            duration_ms: expect.any(Number),
          },
        ],
      ]);
      expect(JSON.stringify(track.mock.calls)).not.toContain("private-");
    } finally {
      publisher.stop();
      await publisher.whenSettled();
      for (const remove of unregister) remove();
      if (previous) Object.defineProperty(document, "modelContext", previous);
      else Reflect.deleteProperty(document, "modelContext");
    }
  },
);

it("keeps dispatch, retry, refusal and strict desktop projections distinct", async () => {
  const { cases, saw } = await checkProperty(
    async (draw) => {
      mode.hosted = draw.pick([true, false]);
      const invocation = draw.pick(["command", "manual", "auth_replay"]);
      const finish = draw.pick([
        "refused",
        "success",
        "tool_error",
        "request_error",
      ]);
      const platform = mode.hosted ? "web" : "win";
      const hook = mount();
      try {
        await waitFor(() =>
          expect(
            useUIPlaygroundStore.getState().tools[args.toolName],
          ).toBeDefined(),
        );
        track.mockClear();
        const post = vi.fn(async () =>
          finish === "request_error"
            ? Response.json({ error: "private-error" }, { status: 503 })
            : Response.json({
                status: "completed",
                result: {
                  isError: finish === "tool_error",
                  content: [{ type: "text", text: "private-result" }],
                },
              }),
        );
        if (mode.hosted && finish === "success") {
          post.mockResolvedValueOnce(
            Response.json(
              { code: "RATE_LIMITED" },
              { status: 429, headers: { "Retry-After": "0" } },
            ),
          );
        }
        vi.stubGlobal("fetch", post);
        await act(async () => {
          await hook.result.current.executeTool({
            ...args,
            toolName: finish === "refused" ? "" : args.toolName,
            fromCommand: invocation === "command",
            scopeStepUpReplay: invocation === "auth_replay",
          });
        });
        draw.saw(finish);
        if (finish === "refused") {
          expect(post).not.toHaveBeenCalled();
          expect(requests()).toEqual([]);
          return;
        }
        expect(post).toHaveBeenCalledTimes(
          mode.hosted && finish === "success" ? 2 : 1,
        );
        const source = { location: "ui_playground", invocation };
        expect(requests()).toEqual([
          ["tool_request_started", source],
          [
            "tool_request_outcome",
            {
              ...source,
              reason: finish === "success" ? "none" : finish,
              outcome: finish === "success" ? "finished" : "failed",
              duration_ms: expect.any(Number),
              ...(finish === "request_error" ? { http_status: 503 } : {}),
            },
          ],
        ]);
        expect(track).toHaveBeenCalledWith(
          "app_builder_tool_executed",
          expect.objectContaining({ success: finish === "success" }),
        );
        for (const [event, props] of requests()) {
          const project = (via: unknown) =>
            rebuildStrictPostHogEvent({
              event,
              properties: {
                ...props,
                platform,
                invocation: via,
                ...args,
                $session_id: "private-session",
              },
            });
          expect(project(invocation)?.properties).toMatchObject({
            ...props,
            platform,
            distinct_id: "strict",
          });
          expect(JSON.stringify(project(invocation))).not.toContain("private-");
          expect(project("private-source")).toBeNull();
          expect(project(undefined)).toBeNull();
        }
        expect(JSON.stringify(track.mock.calls)).not.toContain("private-");
      } finally {
        hook.unmount();
        useUIPlaygroundStore.getState().reset();
      }
    },
    { everyCase: true, maxCases: 24, maxMs: 2000 },
  );
  expect(cases).toBe(24);
  expect(saw).toEqual({
    refused: 6,
    success: 6,
    tool_error: 6,
    request_error: 6,
  });
}, 30000);
