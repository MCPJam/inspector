/**
 * Full-page create-suite flow: chrome, no modal, Continue creates the suite.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentComposerState } from "@/components/environment-composer/environment-stack";

const {
  flagState,
  capability,
  environmentsRef,
  resolveMock,
  attachmentsRef,
  projectServersRef,
  createServerAttachmentMock,
  hostsRef,
  toastError,
} = vi.hoisted(() => ({
  flagState: { environments: true },
  capability: { matrix: true as boolean | undefined },
  environmentsRef: { current: [] as unknown[] },
  resolveMock: vi.fn(),
  attachmentsRef: {
    current: [
      { _id: "att-1", name: "Excalidraw", serverIds: ["srv-a"] },
    ] as Array<{
      _id: string;
      name: string;
      serverIds: string[];
      resolvedServerNames?: string[];
    }>,
  },
  projectServersRef: {
    current: [] as Array<{ _id: string; name: string }>,
  },
  createServerAttachmentMock: vi.fn(),
  hostsRef: {
    current: [{ hostId: "host-1", name: "Claude", modelId: "gpt-4" }] as Array<{
      hostId: string;
      name: string;
      modelId: string;
    }>,
  },
  toastError: vi.fn(),
}));

// The harness × model picker locks read each host's config; these tests mock
// convex/react without that query, so the reads answer "not known yet".
vi.mock("@/hooks/use-host-harness-targets", () => ({
  useHostDetails: () => ({}),
  useHostHarnessTargets: () => ({}),
  useHostHarnessLoader: () => async () => null,
}));
vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: "light" }) => unknown) =>
    selector({ themeMode: "light" }),
}));

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => flagState.environments,
}));
// Compose mode follows the backend capability now; the flag above only hides
// the named-environment picker inside the composer.
vi.mock("@/components/environment-composer/use-eval-compose-capable", () => ({
  useEvalComposeCapable: () => ({
    capable: capability.matrix === true,
    pending: capability.matrix === undefined,
  }),
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: () => environmentsRef.current,
}));
vi.mock("@/components/environment-composer/use-composer-resolver", () => ({
  useComposerResolver: () => resolveMock,
}));
vi.mock("@/hooks/useViews", () => ({
  useProjectServerAttachments: () => ({
    serverAttachments: attachmentsRef.current,
    isLoading: false,
    isBootstrapping: false,
  }),
  useProjectServers: () => ({
    servers: projectServersRef.current,
    isLoading: false,
    isBootstrapping: false,
  }),
}));
vi.mock("@/hooks/useClients", () => ({
  useHostList: () => ({ hosts: hostsRef.current, isLoading: false }),
}));
vi.mock("@/hooks/use-previewed-client-id", () => ({
  usePreviewedHostId: () => [null, vi.fn()],
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useMutation: () => createServerAttachmentMock,
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: toastError },
}));
vi.mock("@/hooks/useSkillsEnabled", () => ({
  useSkillsEnabled: () => false,
}));
vi.mock("@/hooks/useComputersEnabled", () => ({
  useComputersEnabled: () => false,
}));
// The models pill is capability-gated as well as slot-gated: without the
// backend matrix the slot stays hidden, which is the correct product
// behavior but would make this file's slot assertions vacuous.
vi.mock("@/hooks/use-model-matrix-capability", () => ({
  useModelMatrixCapability: () => true,
}));
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({
    availableModels: [
      { id: "gpt-4", name: "GPT-4", provider: "openai" },
      { id: "claude-test", name: "Claude Haiku", provider: "anthropic" },
    ],
  }),
}));
vi.mock("@/components/hosts/server-picker", () => ({
  ServerPicker: ({
    triggerTestId,
    value,
    pendingServer,
    onChange,
    emptyTriggerLabel,
    "aria-invalid": ariaInvalid,
    "aria-describedby": ariaDescribedBy,
  }: {
    triggerTestId?: string;
    value: string | null;
    pendingServer?: { id: string; name: string } | null;
    onChange: (id: string) => void;
    emptyTriggerLabel?: string;
    "aria-invalid"?: boolean;
    "aria-describedby"?: string;
  }) => (
    <button
      type="button"
      data-testid={triggerTestId ?? "server-picker"}
      // Exposed rather than rendered: the page seeds a selection on mount, so
      // the empty label never reaches the screen here even though it is what
      // ships for a project with no groups.
      data-empty-label={emptyTriggerLabel}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      onClick={() => onChange("att-1")}
    >
      {value ?? pendingServer?.name ?? emptyTriggerLabel}
    </button>
  ),
}));
vi.mock("@/components/project-environments/environment-picker", () => ({
  MAX_SUITE_ENVIRONMENTS: 10,
  EnvironmentPicker: () => null,
}));
vi.mock("@/lib/app-navigation", () => ({
  navigateApp: vi.fn(),
  routePaths: { hosts: "/hosts", environments: "/environments" },
}));
vi.mock("@/components/hosts/CreateHostDialog", () => ({
  CreateHostDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="create-host-dialog" /> : null,
}));

import { DEFAULT_CREATE_SUITE_NAME } from "../create-suite-prefill";
import {
  CreateSuitePage,
  EVALS_CREATE_SERVER_SLOTS,
} from "../create-suite-page";
import { buildEvalTargetMatrixRows } from "../eval-target-matrix";

describe("CreateSuitePage", () => {
  const onCancel = vi.fn();
  const onSubmit = vi.fn(async () => {});

  beforeEach(() => {
    onCancel.mockReset();
    onSubmit.mockReset();
    onSubmit.mockResolvedValue(undefined);
    toastError.mockReset();
    flagState.environments = true;
    capability.matrix = true;
    environmentsRef.current = [];
    attachmentsRef.current = [
      { _id: "att-1", name: "Excalidraw", serverIds: ["srv-a"] },
    ];
    projectServersRef.current = [];
    createServerAttachmentMock.mockReset();
    createServerAttachmentMock.mockResolvedValue({ _id: "att-minted" });
    hostsRef.current = [{ hostId: "host-1", name: "Claude", modelId: "gpt-4" }];
    resolveMock.mockReset();
    resolveMock.mockResolvedValue({
      environmentIds: ["env-1"],
      environments: [
        {
          environmentId: "env-1",
          hostId: "host-1",
          serverAttachmentId: "att-1",
        },
      ],
      createdIds: ["env-1"],
      reusedIds: [],
    });
  });

  it("explains how to continue when a saved case draft cannot reopen", () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        projectId="proj-1"
        recoveringCaseDraft
      />,
    );

    expect(
      screen.getByText(
        "Couldn't reopen this case draft. Create a suite to generate new cases.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("create-suite-continue")).toBeInTheDocument();
  });

  it("shows an inline server error in the same vocabulary the field invites", async () => {
    // `hasServer` is satisfied by ANY serverAttachments row, including the one
    // minted for a bare server, so a reason that says "server group" tells the
    // user to go and do something narrower than what would unblock them —
    // the split BB-142 exists to remove.
    attachmentsRef.current = [];
    projectServersRef.current = [];
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    const continueButton = screen.getByTestId("create-suite-continue");
    expect(continueButton).not.toBeDisabled();
    fireEvent.click(continueButton);

    const error = screen.getByRole("alert");
    expect(error).toHaveTextContent("Pick a server or group.");
    expect(screen.queryByText(/Pick a server group/)).toBeNull();
    expect(
      screen.getByTestId("create-suite-servers-servers-picker"),
    ).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("create-suite-servers-servers-picker"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders a full page, not a dialog", () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    expect(screen.getByTestId("create-suite-page")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Create a new eval suite" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Set up the client you will be evaluating."),
    ).toBeTruthy();
    expect(screen.getByText("Evaluate")).toBeTruthy();
    expect(screen.getByText("New suite")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^continue$/i })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^create suite$/i }),
    ).toBeNull();
  });

  it("uses the Where it runs table to configure client rows and model overrides", async () => {
    expect(EVALS_CREATE_SERVER_SLOTS).toEqual(["servers"]);

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    expect(screen.getByTestId("create-suite-servers-lego-strip")).toBeTruthy();
    expect(
      screen.getByTestId("create-suite-servers-servers-picker"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Claude", exact: true }),
      ).toBeTruthy();
    });
    expect(screen.getByTestId("create-suite-target-matrix")).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Claude" })).toBeTruthy();
    expect(screen.getByTestId("create-suite-model-host-1")).toBeTruthy();
    expect(screen.getByTestId("create-suite-add-client")).toHaveTextContent(
      "Add client",
    );
    expect(screen.queryByText("Execution matrix")).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Targets" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove Claude" }));
    expect(screen.queryByRole("button", { name: "Remove Claude" })).toBeNull();
    expect(screen.getByRole("table")).toBeTruthy();
    fireEvent.click(screen.getByTestId("create-suite-add-client"));
    fireEvent.click(screen.getByTestId("client-row-host-1"));
    expect(screen.getByRole("button", { name: "Remove Claude" })).toBeTruthy();
  });

  it("opens the New Client modal from Add clients, like Playground", async () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );
    fireEvent.click(screen.getByTestId("create-suite-add-client"));
    fireEvent.click(screen.getByRole("button", { name: "Add clients" }));
    expect(screen.getByTestId("create-host-dialog")).toBeTruthy();
  });

  it("adds and removes models through the playground's searchable picker", async () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("create-suite-model-host-1")).toHaveTextContent(
        "GPT-4",
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Add model", exact: true }),
    );
    expect(screen.getByPlaceholderText("Search models")).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /Claude Haiku/ }));
    expect(screen.getByTestId("create-suite-model-host-1")).toHaveTextContent(
      "Claude Haiku",
    );
    expect(screen.getByTestId("create-suite-model-host-1")).toHaveTextContent(
      "GPT-4",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Claude Haiku model" }),
    );
    expect(
      screen.getByTestId("create-suite-model-host-1"),
    ).not.toHaveTextContent("Claude Haiku");
    expect(screen.getByTestId("create-suite-model-host-1")).toHaveTextContent(
      "GPT-4",
    );
  });

  it("keeps each client's model overrides independent", () => {
    expect(
      buildEvalTargetMatrixRows({
        hostIds: ["claude", "cursor"],
        hosts: [
          { hostId: "claude", name: "Claude", modelId: "claude-default" },
          { hostId: "cursor", name: "Cursor", modelId: "gpt-default" },
        ],
        modelSelection: {
          includeClientDefaults: true,
          explicitTargets: [],
        },
        modelSelectionsByHost: {
          claude: {
            includeClientDefaults: true,
            explicitTargets: [{ modelId: "gpt-5.1" }],
          },
          cursor: {
            includeClientDefaults: false,
            explicitTargets: [{ modelId: "claude-sonnet" }],
          },
        },
        availableModels: [
          { id: "claude-default", name: "Claude Default" },
          { id: "gpt-default", name: "GPT Default" },
          { id: "gpt-5.1", name: "GPT-5.1" },
          { id: "claude-sonnet", name: "Claude Sonnet" },
        ],
      }),
    ).toEqual([
      {
        hostId: "claude",
        clientName: "Claude",
        modelLabels: ["Client default · Claude Default", "GPT-5.1"],
      },
      {
        hostId: "cursor",
        clientName: "Cursor",
        modelLabels: ["Claude Sonnet"],
      },
    ]);
  });

  it("labels two efforts of one model by what differs", () => {
    const sonnet = (effort: "low" | "high") => ({
      modelId: "claude-sonnet",
      source: "hosted" as const,
      fallback: { provider: "none" as const, model: "none" as const },
      settings: { reasoningEffort: effort },
    });
    expect(
      buildEvalTargetMatrixRows({
        hostIds: ["claude"],
        hosts: [{ hostId: "claude", name: "Claude", modelId: "" }],
        modelSelection: undefined,
        modelSelectionsByHost: {
          claude: {
            includeClientDefaults: false,
            explicitTargets: [
              { modelId: "claude-sonnet", selection: sonnet("high") },
              { modelId: "claude-sonnet", selection: sonnet("low") },
              { modelId: "gpt-5.1" },
            ],
          },
        },
        availableModels: [
          { id: "gpt-5.1", name: "GPT-5.1" },
          { id: "claude-sonnet", name: "Claude Sonnet" },
        ],
      })[0]?.modelLabels,
    ).toEqual(["Claude Sonnet · High", "Claude Sonnet · Low", "GPT-5.1"]);
  });

  it("labels the models pill with the seeded client's default model", async () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("create-suite-model-host-1")).toHaveTextContent(
        "GPT-4",
      );
    });
  });

  it("seeds a default suite name so Continue is enabled without typing", async () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    const nameInput = screen.getByTestId("create-suite-name");
    expect(nameInput).toHaveValue(DEFAULT_CREATE_SUITE_NAME);
    expect(nameInput).toHaveAttribute("placeholder", DEFAULT_CREATE_SUITE_NAME);

    await waitFor(() => {
      expect(screen.getByTestId("create-suite-continue")).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId("create-suite-continue"));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ name: DEFAULT_CREATE_SUITE_NAME }),
      );
    });
  });

  it("increments Suite N from existing numbered suite names", () => {
    const { rerender } = render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        existingSuiteNames={["Suite 1", "Checkout", "Suite 2"]}
      />,
    );

    const nameInput = screen.getByTestId("create-suite-name");
    expect(nameInput).toHaveValue("Suite 3");
    expect(nameInput).toHaveAttribute("placeholder", "Suite 3");

    rerender(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        existingSuiteNames={["Suite 1", "Checkout", "Suite 2", "Suite 3"]}
      />,
    );
    expect(screen.getByTestId("create-suite-name")).toHaveValue("Suite 4");
  });

  it("shows an inline error when the default name is cleared and clears it on edit", async () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    const nameInput = screen.getByTestId("create-suite-name");
    fireEvent.change(nameInput, { target: { value: "" } });

    expect(nameInput).toHaveValue("");
    expect(nameInput).toHaveAttribute("placeholder", DEFAULT_CREATE_SUITE_NAME);
    expect(screen.getByTestId("create-suite-continue")).not.toBeDisabled();

    fireEvent.click(screen.getByTestId("create-suite-continue"));
    expect(screen.getByText("Add a suite name.")).toHaveAttribute(
      "role",
      "alert",
    );
    expect(nameInput).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(nameInput, { target: { value: "My suite" } });
    expect(screen.queryByText("Add a suite name.")).toBeNull();
  });

  it("prefills from projectServers when initialServerId has no attachment and mints on Continue", async () => {
    attachmentsRef.current = [];
    projectServersRef.current = [{ _id: "srv-a", name: "checkout-server" }];
    resolveMock.mockResolvedValue({
      environmentIds: ["env-1"],
      environments: [
        {
          environmentId: "env-1",
          hostId: "host-1",
          serverAttachmentId: "att-minted",
        },
      ],
      createdIds: ["env-1"],
      reusedIds: [],
    });

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        initialName="checkout-server"
        initialServerId="srv-a"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("create-suite-servers-servers-picker"),
      ).toHaveTextContent("checkout-server");
    });
    expect(createServerAttachmentMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("create-suite-continue"));

    await waitFor(() => {
      expect(createServerAttachmentMock).toHaveBeenCalledWith({
        projectId: "proj-1",
        name: "checkout-server",
        serverIds: ["srv-a"],
      });
    });
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "checkout-server",
          environmentIds: ["env-1"],
          serverAttachmentId: "att-minted",
        }),
      );
    });
  });

  it("auto-preselects the first project server when no serverAttachments exist yet", async () => {
    attachmentsRef.current = [];
    projectServersRef.current = [
      { _id: "srv-1", name: "first-server" },
      { _id: "srv-2", name: "second-server" },
    ];
    resolveMock.mockResolvedValue({
      environmentIds: ["env-1"],
      environments: [
        {
          environmentId: "env-1",
          hostId: "host-1",
          serverAttachmentId: "att-minted",
        },
      ],
      createdIds: ["env-1"],
      reusedIds: [],
    });

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("create-suite-servers-servers-picker"),
      ).toHaveTextContent("first-server");
    });
    expect(createServerAttachmentMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("create-suite-continue"));

    await waitFor(() => {
      expect(createServerAttachmentMock).toHaveBeenCalledWith({
        projectId: "proj-1",
        name: "first-server",
        serverIds: ["srv-1"],
      });
    });
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          serverAttachmentId: "att-minted",
        }),
      );
    });
  });

  it("creates no serverAttachment when Cancel is clicked with a prefilled bare server", async () => {
    attachmentsRef.current = [];
    projectServersRef.current = [{ _id: "srv-a", name: "checkout-server" }];

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        initialName="checkout-server"
        initialServerId="srv-a"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("create-suite-servers-servers-picker"),
      ).toHaveTextContent("checkout-server");
    });

    fireEvent.click(screen.getByTestId("create-suite-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(createServerAttachmentMock).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows a shaped Convex error toast and stops submitting when creating the server group fails", async () => {
    attachmentsRef.current = [];
    projectServersRef.current = [{ _id: "srv-a", name: "checkout-server" }];
    createServerAttachmentMock.mockRejectedValueOnce(
      new Error(
        "[CONVEX M(serverAttachments:createServerAttachment)] [Request ID: 0123456789abcdef] Server Error",
      ),
    );

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        initialName="checkout-server"
        initialServerId="srv-a"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("create-suite-servers-servers-picker"),
      ).toHaveTextContent("checkout-server");
    });

    fireEvent.click(screen.getByTestId("create-suite-continue"));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Something went wrong (ref 0123456789abcdef)",
      );
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByTestId("create-suite-continue")).not.toBeDisabled();
  });

  it("reuses the created server group on retry without creating a second group", async () => {
    attachmentsRef.current = [];
    projectServersRef.current = [{ _id: "srv-a", name: "checkout-server" }];
    createServerAttachmentMock.mockResolvedValue({ _id: "att-minted" });
    resolveMock.mockImplementation(
      async ({ state }: { state: EnvironmentComposerState }) => ({
        environmentIds: ["env-1"],
        environments: [
          {
            environmentId: "env-1",
            hostId: "host-1",
            serverAttachmentId: state.stack.serverAttachmentId,
          },
        ],
        createdIds: ["env-1"],
        reusedIds: [],
        skipped: [],
      }),
    );
    onSubmit
      .mockRejectedValueOnce(new Error("Temporary failure"))
      .mockResolvedValueOnce(undefined);

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        initialName="checkout-server"
        initialServerId="srv-a"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("create-suite-servers-servers-picker"),
      ).toHaveTextContent("checkout-server");
    });

    fireEvent.click(screen.getByTestId("create-suite-continue"));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(createServerAttachmentMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("create-suite-continue"));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(2);
    });
    expect(createServerAttachmentMock).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        serverAttachmentId: "att-minted",
      }),
    );
  });

  it("shows an inline client error when all clients are removed and clears it on re-add", async () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Remove Claude" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove Claude" }));
    fireEvent.click(screen.getByTestId("create-suite-continue"));

    expect(screen.getByText("Choose a client.")).toHaveAttribute(
      "role",
      "alert",
    );
    expect(screen.getByTestId("create-suite-add-client")).toHaveAttribute(
      "aria-describedby",
      "create-suite-clients-error",
    );
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("create-suite-add-client"));
    fireEvent.click(screen.getByTestId("client-row-host-1"));
    expect(screen.queryByText("Choose a client.")).toBeNull();
    expect(
      screen.getByTestId("create-suite-add-client"),
    ).not.toHaveAttribute("aria-describedby");
  });

  it("prefills the suite name from an empty-hero server card", () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        initialName="checkout-server"
        initialServerId="srv-a"
        existingSuiteNames={["Suite 1"]}
      />,
    );

    expect(screen.getByTestId("create-suite-name")).toHaveValue(
      "checkout-server",
    );
  });

  it("keeps an edited suite name when a later initialName arrives", () => {
    const { rerender } = render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        existingSuiteNames={["Suite 1"]}
      />,
    );

    fireEvent.change(screen.getByTestId("create-suite-name"), {
      target: { value: "My checkout suite" },
    });
    expect(screen.getByTestId("create-suite-name")).toHaveValue(
      "My checkout suite",
    );

    rerender(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        initialName="checkout-server"
        existingSuiteNames={["Suite 1"]}
      />,
    );

    expect(screen.getByTestId("create-suite-name")).toHaveValue(
      "My checkout suite",
    );
  });

  it("Cancel returns to the Evaluate list", () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    fireEvent.click(screen.getByTestId("create-suite-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Evaluate" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("Continue creates the suite from the composed environment", async () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    fireEvent.change(screen.getByTestId("create-suite-name"), {
      target: { value: "Checkout flows" },
    });

    await waitFor(() => {
      expect(screen.getByTestId("create-suite-continue")).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId("create-suite-continue"));

    await waitFor(() => {
      expect(resolveMock).toHaveBeenCalled();
    });
    const resolveArg = resolveMock.mock.calls[0][0] as {
      state: EnvironmentComposerState;
    };
    expect(resolveArg.state.stack.hostIds).toEqual(["host-1"]);
    expect(resolveArg.state.stack.serverAttachmentId).toBe("att-1");

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Checkout flows",
          environmentIds: ["env-1"],
          serverAttachmentId: "att-1",
          hostAttachments: [
            { namedHostId: "host-1", enabledOptionalServerIds: [] },
          ],
        }),
      );
    });
  });

  it("Continue sends legacy attachments when the backend cannot compose", async () => {
    capability.matrix = false;

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    fireEvent.change(screen.getByTestId("create-suite-name"), {
      target: { value: "Legacy suite" },
    });

    await waitFor(() => {
      expect(screen.getByTestId("create-suite-continue")).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId("create-suite-continue"));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Legacy suite",
          serverAttachmentId: "att-1",
          hostAttachments: [
            { namedHostId: "host-1", enabledOptionalServerIds: [] },
          ],
        }),
      );
    });
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("never pins the empty-hero server into the host attachment", async () => {
    // `initialServerId` seeds the composer's server group and is never cleared
    // when the user picks a different one, so carrying it into the attachment
    // would attach a server they have since navigated away from. Every other
    // creation path (compose mode, the shipped dialog) sends [].
    capability.matrix = false;

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
        initialServerId="srv-a"
      />,
    );

    fireEvent.change(screen.getByTestId("create-suite-name"), {
      target: { value: "From a server card" },
    });

    await waitFor(() => {
      expect(screen.getByTestId("create-suite-continue")).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId("create-suite-continue"));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "From a server card",
          hostAttachments: [
            { namedHostId: "host-1", enabledOptionalServerIds: [] },
          ],
        }),
      );
    });
  });
});

describe("create suite — what the empty server field says", () => {
  it("asks for a server or a group, in BB-142's vocabulary", async () => {
    render(
      <CreateSuitePage
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    const trigger = await screen.findByTestId(
      "create-suite-servers-servers-picker",
    );
    // "server group" is the vocabulary BB-142 replaced; this surface was the
    // last caller still passing it, and the composer default it overrides
    // ("Servers · client default") is wrong here because the server is
    // REQUIRED — `serverOptional={false}` — so there is no client default to
    // fall back to.
    const label = trigger.getAttribute("data-empty-label") ?? "";
    expect(label).not.toMatch(/server group/i);
    expect(label).toMatch(/pick a server or group/i);
  });
});
