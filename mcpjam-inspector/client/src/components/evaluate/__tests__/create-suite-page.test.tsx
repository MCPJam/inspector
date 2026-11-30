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
  hostsRef,
  projectDefaultRef,
  previewedHostIdRef,
  toastError,
} = vi.hoisted(() => ({
  flagState: { environments: true },
  capability: { matrix: true as boolean | undefined },
  environmentsRef: { current: [] as unknown[] },
  resolveMock: vi.fn(),
  attachmentsRef: {
    current: [
      { _id: "att-1", name: "Excalidraw", serverIds: ["srv-a"] },
    ] as Array<{ _id: string; name: string; serverIds: string[] }>,
  },
  hostsRef: {
    current: [
      {
        hostId: "host-1",
        name: "Claude",
        modelId: "gpt-4",
        hostConfigId: "cfg-1",
      },
    ] as Array<{
      hostId: string;
      name: string;
      modelId: string;
      hostConfigId: string;
    }>,
  },
  projectDefaultRef: { current: null as { id?: string } | null | undefined },
  previewedHostIdRef: { current: null as string | null },
  toastError: vi.fn(),
}));

// The harness × model picker locks read each host's config; these tests mock
// convex/react without that query, so the reads answer "not known yet".
vi.mock("@/hooks/use-host-harness-targets", () => ({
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
  }),
}));
vi.mock("@/hooks/useClients", () => ({
  useHostList: () => ({ hosts: hostsRef.current, isLoading: false }),
}));
vi.mock("@/hooks/use-previewed-client-id", () => ({
  usePreviewedHostId: () => [previewedHostIdRef.current, vi.fn()],
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: () => projectDefaultRef.current,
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
    onChange,
    emptyTriggerLabel,
  }: {
    triggerTestId?: string;
    value: string | null;
    onChange: (id: string) => void;
    emptyTriggerLabel?: string;
  }) => (
    <button
      type="button"
      data-testid={triggerTestId ?? "server-picker"}
      // Exposed rather than rendered: the page seeds a selection on mount, so
      // the empty label never reaches the screen here even though it is what
      // ships for a project with no groups.
      data-empty-label={emptyTriggerLabel}
      onClick={() => onChange("att-1")}
    >
      {value ?? emptyTriggerLabel}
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
    hostsRef.current = [
      {
        hostId: "host-1",
        name: "Claude",
        modelId: "gpt-4",
        hostConfigId: "cfg-1",
      },
    ];
    projectDefaultRef.current = null;
    previewedHostIdRef.current = null;
    attachmentsRef.current = [
      { _id: "att-1", name: "Excalidraw", serverIds: ["srv-a"] },
    ];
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

  it("blocks in the same vocabulary the field invites", async () => {
    // `hasServer` is satisfied by ANY serverAttachments row, including the one
    // minted for a bare server, so a reason that says "server group" tells the
    // user to go and do something narrower than what would unblock them —
    // the split BB-142 exists to remove.
    attachmentsRef.current = [];
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    // The reason lives in a tooltip, which Radix mounts on focus.
    fireEvent.focus(screen.getByTestId("create-suite-continue").parentElement!);

    // Radix renders the content twice: the visible tip and its announcement.
    const [reason] = await screen.findAllByText(/first\.$/);
    expect(reason).toHaveTextContent(/server or group/);
    expect(screen.queryAllByText(/Pick a server group/)).toHaveLength(0);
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

  it("disables Continue again if the default name is cleared", async () => {
    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("create-suite-continue")).not.toBeDisabled();
    });

    fireEvent.change(screen.getByTestId("create-suite-name"), {
      target: { value: "" },
    });

    expect(screen.getByTestId("create-suite-name")).toHaveValue("");
    expect(screen.getByTestId("create-suite-name")).toHaveAttribute(
      "placeholder",
      DEFAULT_CREATE_SUITE_NAME,
    );
    expect(screen.getByTestId("create-suite-continue")).toBeDisabled();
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

  it("seeds a local suite from the project default, not Connect's preview", async () => {
    capability.matrix = false;
    hostsRef.current = [
      {
        hostId: "codex",
        name: "Codex",
        modelId: "gpt-4",
        hostConfigId: "cfg-codex",
      },
      {
        hostId: "opencode",
        name: "OpenCode",
        modelId: "gpt-4",
        hostConfigId: "cfg-opencode",
      },
    ];
    previewedHostIdRef.current = "codex";
    projectDefaultRef.current = { id: "cfg-opencode" };

    render(
      <CreateSuitePage
        onCancel={onCancel}
        onSubmit={onSubmit}
        hostsEnabled
        projectId="proj-1"
      />,
    );
    fireEvent.change(screen.getByTestId("create-suite-name"), {
      target: { value: "OpenCode suite" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("create-suite-continue")).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId("create-suite-continue"));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          hostAttachments: [
            { namedHostId: "opencode", enabledOptionalServerIds: [] },
          ],
        }),
      );
    });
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
