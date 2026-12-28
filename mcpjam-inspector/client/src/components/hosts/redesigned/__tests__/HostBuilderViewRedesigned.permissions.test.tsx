import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDetail } from "@/hooks/useClients";
import { emptyHostConfigInputV2 } from "@/lib/client-config-v2";
import { toast } from "@/lib/toast";
import { HostBuilderViewRedesigned } from "../HostBuilderViewRedesigned";

const { useHost, useCanManageProjectClients, updateHost, navigate } =
  vi.hoisted(() => ({
    useHost: vi.fn(),
    useCanManageProjectClients: vi.fn(),
    updateHost: vi.fn(),
    navigate: vi.fn(),
  }));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: () => undefined,
}));
vi.mock("@/lib/app-navigation", () => ({ useAppNavigate: () => navigate }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/toast", () => ({
  toast: { dismiss: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/hooks/useClients", () => ({
  useHost,
  useHostMutations: () => ({ updateHost }),
}));
vi.mock("@/hooks/useProjects", () => ({
  useCanManageProjectClients,
  useProjectServers: () => ({}),
  useServerMutations: () => ({}),
}));
vi.mock("@/hooks/useAutoConnectProjectServers", () => ({
  useAutoConnectProjectServers: vi.fn(),
}));
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));
vi.mock("@/hooks/useBrowserProfileName", () => ({
  useBrowserProfileName: () => undefined,
}));
vi.mock("@/hooks/useBuiltInToolCatalog", () => ({
  useBuiltInToolCatalog: () => undefined,
}));
vi.mock("@/hooks/useComputersEnabled", () => ({
  useComputersEnabled: () => false,
  useBrowserEnabled: () => false,
}));
vi.mock("@/hooks/useEventsEnabled", () => ({
  useEventsEnabledState: () => false,
}));
vi.mock("@/hooks/useHarnessCapabilities", () => ({
  useHarnessCapabilities: () => ({}),
}));
vi.mock("@/hooks/useProjectComputer", () => ({
  useComputerStatus: () => null,
}));
vi.mock("@/hooks/useSkillsEnabled", () => ({ useSkillsEnabled: () => false }));
vi.mock("@/hooks/useWebClientsEnabled", () => ({
  useWebClientsEnabled: () => false,
}));
vi.mock("@/components/chat-v2/chat-input/model-selector", () => ({
  ModelSelector: () => null,
}));
vi.mock("@/lib/host-compat/use-host-catalog", () => ({
  useHostCatalog: () => ({ status: "loading", catalog: null }),
}));
vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => ({ servers: {} }),
}));
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: "light" }) => unknown) =>
    selector({ themeMode: "light" }),
}));
vi.mock("../HostCanvasSelector", () => ({ HostCanvasSelector: () => null }));
vi.mock("../canvas/RedesignedHostCanvas", () => ({
  RedesignedHostCanvas: () => null,
}));

function renderClient(harness?: "claude-code") {
  const host: HostDetail = {
    hostId: "client",
    name: "Example client",
    config: {
      ...emptyHostConfigInputV2({ harness }),
      id: "saved-config",
      schemaVersion: 2,
    },
  };
  useHost.mockReturnValue({ host });
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <HostBuilderViewRedesigned hostId={host.hostId} projectId="project" />
    </MemoryRouter>,
  );
  return {
    user,
    approval: screen.getByRole("switch", { name: /require tool approval/i }),
  };
}

describe("client editor permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCanManageProjectClients.mockReturnValue({
      canManage: true,
      isLoading: false,
    });
    updateHost.mockResolvedValue({
      hostId: "client",
      hostConfigId: "new-config",
    });
  });

  it.each(["claude-code", undefined] as const)(
    "lets members inspect but not change client settings (harness: %s)",
    async (harness) => {
      useCanManageProjectClients.mockReturnValue({
        canManage: false,
        isLoading: false,
      });
      const { user, approval } = renderClient(harness);

      expect(approval).toBeDisabled();
      expect(
        screen.getByRole("textbox", { name: "Client name" }),
      ).toHaveAttribute("readonly");
      expect(
        screen.getByText("Only project admins can edit this client."),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /save/i }),
      ).not.toBeInTheDocument();
      await user.click(approval);
      expect(approval).not.toBeChecked();
      expect(updateHost).not.toHaveBeenCalled();
    },
  );

  it("keeps settings locked while permissions load", () => {
    useCanManageProjectClients.mockReturnValue({
      canManage: false,
      isLoading: true,
    });
    const { approval } = renderClient("claude-code");

    expect(approval).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /save/i }),
    ).not.toBeInTheDocument();
  });

  it("lets project admins change and save tool approval", async () => {
    const { user, approval } = renderClient("claude-code");

    await user.click(approval);
    expect(approval).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save client" }));
    expect(updateHost).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "client",
        input: expect.objectContaining({ requireToolApproval: true }),
      }),
    );
  });

  it("explains a backend permission refusal without showing the raw error", async () => {
    updateHost.mockRejectedValueOnce(
      new ConvexError({
        code: "FORBIDDEN",
        message: "Insufficient project permissions: requires admin",
      }),
    );
    const { user, approval } = renderClient("claude-code");

    await user.click(approval);
    await user.click(screen.getByRole("button", { name: "Save client" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't save the client. Only project admins can edit this client.",
      ),
    );
  });
});
