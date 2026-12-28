/**
 * The suite header's target bar, in both write modes.
 *
 * What this pins:
 *  - a suite with no project keeps writing the legacy axes, because environments
 *    are project-scoped and no flag changes that;
 *  - a legacy suite in an environment-capable project shows what it already
 *    runs, WITHOUT writing anything, and the first edit converts it;
 *  - edits resolve before they write, so a resolve failure never leaves a
 *    half-updated suite;
 *  - backend rejections (schedule pins especially) reach the user verbatim;
 *  - an archived attachment blocks edits instead of being silently dropped.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvalSuite } from "../types";

const {
  flags,
  capability,
  modelsProbe,
  environmentsRef,
  ensureAdhocMock,
  setSuiteEnvironmentsMock,
  onUpdateMock,
  toastError,
  toastWarning,
  harnessLoader,
  convexClient,
} = vi.hoisted(() => ({
  flags: { environments: true },
  capability: { matrix: true as boolean | undefined },
  modelsProbe: { value: false as boolean | undefined },
  environmentsRef: { current: [] as any[] },
  ensureAdhocMock: vi.fn(),
  setSuiteEnvironmentsMock: vi.fn(async () => ({})),
  onUpdateMock: vi.fn(async () => {}),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  convexClient: {
    query: async () => ({ modelMatrix: modelsProbe.value === true }),
  },
  harnessLoader: {
    current: (async () => null) as (
      hostId: string,
    ) => Promise<{ harnessId: string } | null>,
  },
}));

// The harness × model picker locks read each host's config; these tests mock
// convex/react without that query, so the reads answer "not known yet".
vi.mock("@/hooks/use-host-harness-targets", () => ({
  useHostDetails: () => ({}),
  useHostHarnessTargets: () => ({}),
  useHostHarnessLoader: () => harnessLoader.current,
}));
// The models slot lists the catalog; this suite asserts resolution, not rows.
vi.mock("@/hooks/use-available-models", () => ({
  useAvailableModels: () => ({ availableModels: [] }),
}));
vi.mock("convex/react", () => ({
  useMutation: () => setSuiteEnvironmentsMock,
  useConvexAuth: () => ({ isAuthenticated: true }),
  // The resolver's own capability probe; follows `modelsProbe` so a case that
  // turns the model axis on can also commit through it. One stable client, as
  // the real hook returns — a fresh object per render re-arms the probe.
  useConvex: () => convexClient,
}));

vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => flags.environments,
}));
// The bar keys on the CAPABILITY now, not the flag. `flags.environments` stays
// mocked because the composer inside still reads it for the named-env picker.
vi.mock("@/components/environment-composer/use-eval-compose-capable", () => ({
  useEvalComposeCapable: () => ({
    capable: capability.matrix === true,
    pending: capability.matrix === undefined,
  }),
}));
vi.mock("@/hooks/useProjectSecrets", () => ({
  useProjectSecrets: () => [],
}));
vi.mock("@/hooks/useSkillsEnabled", () => ({
  useSkillsEnabled: () => false,
}));
vi.mock("@/hooks/useSandboxImagesEnabled", () => ({
  useSandboxImagesEnabled: () => false,
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironments: (projectId: string | null) =>
    projectId ? environmentsRef.current : undefined,
  useEnsureAdhocEnvironments: () => ensureAdhocMock,
  useModelMatrixCapability: () => modelsProbe.value,
}));
vi.mock("@/hooks/useClients", () => ({
  useHostList: () => ({
    hosts: [
      { hostId: "host-1", name: "Claude" },
      { hostId: "host-2", name: "Cursor" },
    ],
    isLoading: false,
  }),
}));
vi.mock("@/components/hosts/server-picker", () => ({
  ServerPicker: ({
    value,
    onChange,
    disabled,
  }: {
    value: string | null;
    onChange: (id: string) => void;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      data-testid="server-group-picker"
      disabled={disabled}
      onClick={() => onChange("group-1")}
    >
      {value ?? "none"}
    </button>
  ),
}));
vi.mock("@/components/hosts/CreateHostDialog", () => ({
  CreateHostDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="create-host-dialog" /> : null,
}));
vi.mock("@/components/project-environments/environment-picker", () => ({
  MAX_SUITE_ENVIRONMENTS: 10,
  EnvironmentPicker: ({ triggerTestId }: { triggerTestId?: string }) => (
    <button type="button" data-testid={triggerTestId} />
  ),
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: toastError, warning: toastWarning },
}));
vi.mock("@/lib/app-navigation", () => ({
  navigateApp: vi.fn(),
  buildHostComparePath: () => "/hosts/compare",
  routePaths: { hosts: "/hosts", environments: "/environments" },
}));

import { SuiteEnvironmentComposerBar } from "../suite-environment-composer-bar";

const suite = (over: Partial<EvalSuite> = {}): EvalSuite =>
  ({
    _id: "suite-1",
    name: "Checkout",
    projectId: "proj-1",
    ...over,
  }) as EvalSuite;

function renderBar(over: Partial<EvalSuite> = {}, props: any = {}) {
  render(
    <SuiteEnvironmentComposerBar
      suite={suite(over)}
      onUpdate={onUpdateMock}
      onUpdateServerAttachment={vi.fn()}
      {...props}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // `clearAllMocks` clears CALLS, not implementations — a `mockRejectedValue`
  // from an earlier case would otherwise leak into every case after it.
  setSuiteEnvironmentsMock.mockResolvedValue({});
  flags.environments = true;
  capability.matrix = true;
  modelsProbe.value = false;
  environmentsRef.current = [];
  harnessLoader.current = async () => null;
  ensureAdhocMock.mockImplementation(
    async (args: { stacks: Array<{ hostId: string }> }) =>
      args.stacks.map((stack) => ({
        environment: {
          environmentId: `adhoc-${stack.hostId}`,
          projectId: "proj-1",
          hostId: stack.hostId,
          origin: "adhoc",
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
        },
        created: true,
      })),
  );
});

describe("SuiteEnvironmentComposerBar — environment mode", () => {
  it("seeds a legacy suite from what it runs today, and writes nothing", () => {
    renderBar({
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    // Seeding is display only — a suite must not convert just by being looked at.
    expect(setSuiteEnvironmentsMock).not.toHaveBeenCalled();
    expect(ensureAdhocMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("suite-env-clients-picker")).toHaveTextContent(
      /claude/i,
    );
  });

  it("refuses to convert a legacy suite without a server group", async () => {
    // The suite's legacy group is NOT seeded: an environment suite does not
    // read it, and copying it is how a converted suite ran with no servers.
    renderBar({
      serverAttachmentId: "legacy-group",
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });
    expect(screen.getByTestId("server-group-picker")).toHaveTextContent("none");

    fireEvent.click(screen.getByTestId("suite-env-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError.mock.calls[0][0]).toMatch(/pick a server or group/i);
    expect(ensureAdhocMock).not.toHaveBeenCalled();
    expect(setSuiteEnvironmentsMock).not.toHaveBeenCalled();
  });

  it("converts a legacy suite once a server group is picked", async () => {
    renderBar({
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    fireEvent.click(screen.getByTestId("server-group-picker"));

    await waitFor(() => expect(setSuiteEnvironmentsMock).toHaveBeenCalled());
    // The seeded client keeps running, now with the picked group.
    expect(ensureAdhocMock).toHaveBeenCalledWith({
      projectId: "proj-1",
      stacks: [{ hostId: "host-1", serverAttachmentId: "group-1" }],
    });
    expect(setSuiteEnvironmentsMock).toHaveBeenCalledWith({
      suiteId: "suite-1",
      environmentIds: ["adhoc-host-1"],
    });
    // The legacy client write is NOT also fired — one axis per mode.
    expect(onUpdateMock).not.toHaveBeenCalled();
  });

  it("resolves before writing, so a failed resolve leaves the suite alone", async () => {
    ensureAdhocMock.mockRejectedValue(
      Object.assign(new Error("nope"), {
        data: { message: "Pinning plugin versions requires an admin." },
      }),
    );
    renderBar({
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    fireEvent.click(screen.getByTestId("server-group-picker"));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(setSuiteEnvironmentsMock).not.toHaveBeenCalled();
    expect(toastError.mock.calls[0][0]).toMatch(/requires an admin/i);
  });

  it("surfaces a backend rejection verbatim and rolls the strip back", async () => {
    setSuiteEnvironmentsMock.mockRejectedValue(
      Object.assign(new Error("nope"), {
        data: {
          message:
            'Environment "Alpha" is pinned by an enabled schedule. Disable it first.',
        },
      }),
    );
    renderBar({
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    fireEvent.click(screen.getByTestId("server-group-picker"));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError.mock.calls[0][0]).toMatch(/pinned by an enabled schedule/i);
    await waitFor(() =>
      expect(screen.getByTestId("server-group-picker")).toHaveTextContent(
        "none",
      ),
    );
  });

  it("blocks edits while an attachment is archived, rather than dropping it", () => {
    environmentsRef.current = [
      {
        environmentId: "env-live",
        projectId: "proj-1",
        name: "Alpha",
        hostId: "host-1",
        revision: 1,
      },
    ];
    renderBar({ environmentIds: ["env-live", "env-archived"] } as any);

    expect(screen.getByTestId("suite-env-unresolved-hint")).toBeInTheDocument();
    expect(screen.getByTestId("suite-env-clients-picker")).toBeDisabled();
  });

  it("waits for the environment list before allowing an edit", () => {
    // Resolving against an empty live list would miss a matching NAMED
    // environment and mint an unnamed twin of it.
    environmentsRef.current = undefined as any;
    renderBar({ environmentIds: ["env-live"] } as any);

    expect(screen.getByTestId("suite-env-clients-picker")).toBeDisabled();
    // ...and it must NOT claim the attachment is archived while merely loading.
    expect(
      screen.queryByTestId("suite-env-unresolved-hint"),
    ).not.toBeInTheDocument();
  });

  it("clears the field when the last environment is detached", async () => {
    environmentsRef.current = [
      {
        environmentId: "env-live",
        projectId: "proj-1",
        name: "Alpha",
        origin: "named",
        hostId: "host-1",
        revision: 1,
      },
    ];
    renderBar({ environmentIds: ["env-live"] } as any);

    // Clearing the clients leaves the composition with nowhere to run. That is
    // a legitimate "back to legacy" move, so it clears the field rather than
    // erroring on a composition with no target.
    fireEvent.click(screen.getByTestId("suite-env-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));

    await waitFor(() => expect(setSuiteEnvironmentsMock).toHaveBeenCalled());
    expect(setSuiteEnvironmentsMock).toHaveBeenCalledWith({
      suiteId: "suite-1",
      environmentIds: null,
    });
    expect(ensureAdhocMock).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("blocks editing when two attachments share a client", () => {
    // The strip fans out over hostIds, so these two would resolve to ONE row.
    // Losing a target silently is worse than refusing the edit.
    environmentsRef.current = [
      {
        environmentId: "env-a",
        projectId: "proj-1",
        name: "A",
        origin: "named",
        hostId: "host-1",
        serverAttachmentId: "grp-1",
        revision: 1,
      },
      {
        environmentId: "env-b",
        projectId: "proj-1",
        name: "B",
        origin: "named",
        hostId: "host-1",
        serverAttachmentId: "grp-2",
        revision: 1,
      },
    ];
    renderBar({ environmentIds: ["env-a", "env-b"] } as any);

    expect(screen.getByTestId("suite-env-attachments-collapse-hint")).toBeInTheDocument();
    expect(screen.getByTestId("suite-env-clients-picker")).toBeDisabled();
  });

  it("blocks editing when a lone attachment pins a model the strip cannot show", () => {
    // `useModelMatrixCapability` is mocked false here, so there is no models
    // slot. One attachment means the attachments AGREE, so the collapse check
    // passes it — and seeding reads the absent slot as "client defaults", so
    // the first pill edit would resolve a row without the override and move
    // the suite onto another model without saying so.
    environmentsRef.current = [
      {
        environmentId: "env-a",
        projectId: "proj-1",
        name: "A",
        origin: "named",
        hostId: "host-1",
        modelId: "anthropic/claude-haiku-4.5",
        revision: 1,
      },
    ];
    renderBar({ environmentIds: ["env-a"] } as any);

    expect(
      screen.getByTestId("suite-env-attachments-collapse-hint"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("suite-env-clients-picker")).toBeDisabled();
  });

  it("leaves an inherit-only attachment editable", () => {
    // The guard must not fire on every environment — only ones carrying an
    // override the strip has nowhere to put.
    environmentsRef.current = [
      {
        environmentId: "env-a",
        projectId: "proj-1",
        name: "A",
        origin: "named",
        hostId: "host-1",
        revision: 1,
      },
    ];
    renderBar({ environmentIds: ["env-a"] } as any);

    expect(
      screen.queryByTestId("suite-env-attachments-collapse-hint"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("suite-env-clients-picker")).not.toBeDisabled();
  });

  it("composes cells with the named-environments flag off", () => {
    // The flag gates NAMED environments. Composing ad-hoc cells is ungated
    // launch-path substrate, so an unflagged user still gets clients x models.
    flags.environments = false;
    modelsProbe.value = true;
    renderBar({
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    // No named-environment picker — that is what the flag still hides — but
    // the compose strip itself is live.
    expect(
      screen.queryByTestId("suite-env-environments-picker"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("suite-env-clients-picker")).not.toBeDisabled();
  });

  it("names the CLIENT, not its id, when a harness can't run a chosen model", async () => {
    // host-1 runs Codex, which the pinned CLI can't run gpt-5.6-luna on;
    // host-2 is emulated and can. The edit must still resolve (host-2's cell
    // is minted) and the warning must say "Claude", not "host-1".
    modelsProbe.value = true;
    harnessLoader.current = async (hostId) =>
      hostId === "host-1" ? { harnessId: "codex" } : null;
    environmentsRef.current = [
      {
        environmentId: "adhoc-luna",
        projectId: "proj-1",
        origin: "adhoc",
        hostId: "host-1",
        modelId: "openai/gpt-5.6-luna",
        // An eval environment carries its server group; one without is
        // refused before the harness check this test is about.
        serverAttachmentId: "group-1",
        revision: 1,
      },
    ];
    renderBar({ environmentIds: ["adhoc-luna"] } as any);
    // Let the resolver's model-matrix capability probe settle first.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fireEvent.click(screen.getByTestId("suite-env-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));

    await waitFor(() =>
      expect(
        setSuiteEnvironmentsMock.mock.calls.length + toastError.mock.calls.length,
      ).toBeGreaterThan(0),
    );
    expect(toastError.mock.calls).toEqual([]);
    expect(ensureAdhocMock).toHaveBeenCalledWith({
      projectId: "proj-1",
      stacks: [
        {
          hostId: "host-2",
          modelId: "openai/gpt-5.6-luna",
          serverAttachmentId: "group-1",
        },
      ],
    });
    expect(toastWarning).toHaveBeenCalledTimes(1);
    const summary = toastWarning.mock.calls[0][0] as string;
    expect(summary).toContain("Claude × openai/gpt-5.6-luna");
    expect(summary).not.toContain("host-1");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says what the first edit will convert", () => {
    renderBar({
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    expect(screen.getByTestId("suite-env-convert-hint")).toBeInTheDocument();
  });

  it("drops the conversion note once the suite already runs cells", () => {
    environmentsRef.current = [
      {
        environmentId: "env-a",
        projectId: "proj-1",
        origin: "adhoc",
        hostId: "host-1",
        revision: 1,
      },
    ];
    renderBar({ environmentIds: ["env-a"] } as any);

    expect(
      screen.queryByTestId("suite-env-convert-hint"),
    ).not.toBeInTheDocument();
  });
});

describe("SuiteEnvironmentComposerBar — legacy mode", () => {
  it("writes host attachments for a suite with no project", async () => {
    renderBar({
      projectId: undefined,
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    // No project ⇒ no cells to compose into; the strip still renders, it just
    // writes the fields this suite actually runs.
    expect(
      screen.queryByTestId("suite-env-environments-picker"),
    ).not.toBeInTheDocument();
    expect(setSuiteEnvironmentsMock).not.toHaveBeenCalled();
  });

  it("writes host attachments when the backend cannot compose cells", async () => {
    // Deploy skew: `modelMatrix` false means this backend does not accept a
    // model on a cell, so the legacy axes are the honest thing to offer.
    capability.matrix = false;
    renderBar({
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    fireEvent.click(screen.getByTestId("suite-env-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^cursor$/i }));

    await waitFor(() => expect(onUpdateMock).toHaveBeenCalled());
    expect(onUpdateMock).toHaveBeenCalledWith([
      { namedHostId: "host-1", enabledOptionalServerIds: [] },
      { namedHostId: "host-2", enabledOptionalServerIds: [] },
    ]);
    expect(setSuiteEnvironmentsMock).not.toHaveBeenCalled();
  });

  it("refuses the last detach — a suite with no client cannot run", async () => {
    capability.matrix = false;
    renderBar({
      hostAttachments: [
        { namedHostId: "host-1", enabledOptionalServerIds: [] },
      ] as any,
    });

    fireEvent.click(screen.getByTestId("suite-env-clients-picker"));
    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));

    expect(onUpdateMock).not.toHaveBeenCalled();
  });

  it("is NOT editable for a cell suite this backend cannot compose", () => {
    // `buildSuiteRunPlans` prefers environmentIds, so a legacy client write here
    // would report success and change nothing about what runs.
    capability.matrix = false;
    renderBar({
      environmentIds: ["env-a"],
      hostAttachments: [
        { namedHostId: "host-1", hostName: "Claude", enabledOptionalServerIds: [] },
      ] as any,
    } as any);

    expect(
      screen.queryByTestId("suite-env-clients-picker"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Claude")).toBeInTheDocument();
  });

  it("renders read-only when the caller says so", () => {
    capability.matrix = false;
    renderBar(
      {
        hostAttachments: [
          { namedHostId: "host-1", hostName: "Claude", enabledOptionalServerIds: [] },
        ] as any,
      },
      { readOnly: true },
    );

    expect(
      screen.queryByTestId("suite-env-clients-picker"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Claude")).toBeInTheDocument();
  });
});

describe("eval zero-server notice", () => {
  it.each(["named", "adhoc"])(
    "shows for a %s environment without a group",
    (origin) => {
      environmentsRef.current = [
        {
          environmentId: "env-1",
          projectId: "proj-1",
          hostId: "host-1",
          name: origin === "named" ? "Saved" : undefined,
          origin,
          revision: 1,
        },
      ];
      renderBar({ environmentIds: ["env-1"] });
      expect(screen.getByTestId("suite-env-no-servers-hint")).toHaveTextContent(
        "No server group picked. Runs will have no tools.",
      );
    },
  );
  it.each([{ serverAttachmentId: "group-1" }, { pluginVersionIds: ["pin-1"] }])(
    "does not claim no tools for explicit picks %j",
    (pick) => {
      environmentsRef.current = [
        {
          environmentId: "env-1",
          projectId: "proj-1",
          hostId: "host-1",
          name: "Saved",
          origin: "named",
          revision: 1,
          ...pick,
        },
      ];
      renderBar({ environmentIds: ["env-1"] });
      expect(screen.queryByTestId("suite-env-no-servers-hint")).toBeNull();
    },
  );
});
