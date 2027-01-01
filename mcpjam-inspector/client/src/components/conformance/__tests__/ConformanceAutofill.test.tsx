import { act, fireEvent, render, screen } from "@testing-library/react";
import { deferred } from "@mcpjam/testing/unit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createConnectedServer,
  createHttpServerConfig,
} from "@/test/factories";
import {
  AUTOFILL_WARNING,
  type ConformanceAutofillPreview,
} from "@/shared/conformance-autofill-preview";
import type { ConformanceProbes } from "@/shared/conformance-settings";
import { AutofilledRunContext, approvedRun } from "@/hooks/use-autofilled-run";
import { ConformanceAutofillScope } from "../ConformanceAutofill";
import { ConformanceSettings } from "../ConformanceSettings";
import { ConformanceSetup } from "../ConformanceSetup";
import { editedInputs } from "../autofill-inputs";
import { CheckRow } from "../ConformanceCheckRows";

const api = vi.hoisted(() => ({
  autofillConformance: vi.fn(),
  reviewConformanceAutofill: vi.fn(),
  decideConformanceAutofill: vi.fn(),
  saveConformanceCorrections: vi.fn(),
}));
const actor = vi.hoisted(() => ({
  signedIn: true,
  search: "",
  hosted: false,
  defaultAccount: "account",
}));
vi.mock("@/lib/apis/mode-client", async (original) => ({
  ...(await original<typeof import("@/lib/apis/mode-client")>()),
  isHostedMode: () => actor.hosted,
}));
vi.mock("@/hooks/use-hosted-oauth-connections", () => ({
  useHostedOAuthConnections: () => ({
    loaded: true,
    connections: [{ isDefault: true, connectionId: actor.defaultAccount }],
  }),
}));
vi.mock("@/lib/apis/conformance-autofill", () => api);
vi.mock("@/hooks/use-is-member-actor", () => ({
  useIsMemberActor: () => actor.signedIn,
}));
vi.mock("@/hooks/use-inspector-auth", () => ({
  useInspectorAuth: () => ({ signIn: vi.fn() }),
}));
vi.mock("@/lib/app-navigation", async (original) => ({
  ...(await original<typeof import("@/lib/app-navigation")>()),
  useCurrentLocationParts: () => ({ search: actor.search }),
}));
vi.mock("posthog-js/react", () => ({ useFeatureFlagEnabled: () => false }));
vi.mock("@/hooks/use-conformance-protocol-connection", () => ({
  useConformanceProtocolConnection: () => ({ ready: true, checking: false }),
}));
// Keep the real settings autosave, launch and approval flows. One field stands
// in for the full per-suite editor, which has its own interaction tests.
vi.mock("../ConformanceChecksEditor", () => ({
  ConformanceChecksEditor: ({
    probes,
    onProbesChange,
  }: {
    probes: ConformanceProbes;
    onProbesChange: (next: ConformanceProbes) => void;
  }) => (
    <input
      aria-label="Tool"
      value={probes.logProbe?.toolName ?? ""}
      onChange={(event) =>
        onProbesChange({
          ...probes,
          logProbe: { toolName: event.target.value },
        })
      }
    />
  ),
}));

const server = createConnectedServer({
  name: "alpha",
  config: createHttpServerConfig("https://example.com/mcp"),
});
const project = {
  projectId: "project",
  serversByName: new Map([["alpha", "saved"]]),
};
const preview = (
  overrides: Partial<ConformanceAutofillPreview> = {},
): ConformanceAutofillPreview => ({
  planId: "prepared",
  status: "pending",
  projectId: project.projectId,
  serverName: server.name,
  serverId: "saved",
  version: "auto",
  connectionId: "account",
  probes: { logProbe: { toolName: "write" } },
  selection: { tasks: [] },
  checks: [
    {
      checkId: "logging",
      suite: "protocol",
      description: "Log a message",
      source: "ai",
      toolName: "write",
      mayWrite: true,
    },
    {
      checkId: "scope",
      suite: "oauth",
      description: "Access",
      source: "missing",
    },
  ],
  expiresAt: Number.MAX_SAFE_INTEGER,
  warning: AUTOFILL_WARNING,
  ...overrides,
});
const run = vi.fn();
const setup = (
  <ConformanceSetup
    servers={[server]}
    initialServerName={server.name}
    initialVersionPin="auto"
    initialDefaults={{ inputs: {}, selection: {} }}
    onRun={run}
    onCancel={vi.fn()}
  />
);
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.resetAllMocks();
  actor.signedIn = true;
  actor.hosted = false;
  actor.defaultAccount = "account";
  actor.search = "";
  api.autofillConformance.mockResolvedValue(preview());
  api.reviewConformanceAutofill.mockResolvedValue(preview());
  api.decideConformanceAutofill.mockResolvedValue({ ok: true });
  api.saveConformanceCorrections.mockResolvedValue({ ok: true });
});

describe("Autofill", () => {
  it("keeps local-only runs manual and gates project autofill on sign-in", () => {
    const view = render(
      <ConformanceAutofillScope {...project} projectId={null}>
        {setup}
      </ConformanceAutofillScope>,
    );
    expect(screen.queryByText("Autofill all")).toBeNull();
    actor.signedIn = false;
    view.rerender(
      <ConformanceAutofillScope {...project}>{setup}</ConformanceAutofillScope>,
    );
    expect(screen.getByText("Sign in to autofill")).toBeInTheDocument();
    expect(api.autofillConformance).not.toHaveBeenCalled();
  });

  it("waits for one explicit confirmation and runs the exact approved selection", async () => {
    render(
      <ConformanceAutofillScope {...project}>{setup}</ConformanceAutofillScope>,
    );
    click("Autofill all");
    expect(await screen.findByText(AUTOFILL_WARNING)).toBeInTheDocument();
    expect(api.autofillConformance.mock.calls[0][0]).toMatchObject({
      projectId: "project",
      serverId: "saved",
      serverName: "alpha",
      suites: ["protocol", "apps", "tasks", "oauth"],
    });
    expect(run).not.toHaveBeenCalled();
    expect(api.decideConformanceAutofill).not.toHaveBeenCalled();
    await act(async () => {
      click("Run selected checks");
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(api.decideConformanceAutofill).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "prepared" }),
      true,
      expect.any(AbortSignal),
    );
    expect(run).toHaveBeenCalledWith(
      "alpha",
      "auto",
      { tasks: [] },
      preview().probes,
      undefined,
      undefined,
      approvedRun(preview()),
    );
  });

  it("rechecks edits without regenerating them and never runs after failed approval", async () => {
    render(
      <ConformanceAutofillScope {...project}>{setup}</ConformanceAutofillScope>,
    );
    click("Autofill all");
    await screen.findByText(AUTOFILL_WARNING);
    click("Edit inputs");
    fireEvent.change(screen.getByLabelText("Tool"), {
      target: { value: "corrected" },
    });
    const probes = { logProbe: { toolName: "corrected" } };
    api.autofillConformance.mockResolvedValueOnce(
      preview({ planId: "edited", probes }),
    );
    api.decideConformanceAutofill.mockRejectedValueOnce(
      new Error("account changed"),
    );
    click("Run conformance checks");
    await screen.findByText(AUTOFILL_WARNING);
    expect(api.autofillConformance.mock.calls[1][0]).toMatchObject({
      previousPlanId: "prepared",
      connectionId: "account",
      probes,
    });
    click("Run selected checks");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't approve",
    );
    expect(run).not.toHaveBeenCalled();
    click("Edit inputs");
    expect(screen.getByLabelText("Tool")).toHaveValue("corrected");
  });

  it("keeps private inputs and corrections out of the settings autosave", async () => {
    const save = vi.fn();
    const back = vi.fn();
    render(
      <ConformanceAutofillScope {...project}>
        <ConformanceSettings
          server={server}
          serverName={server.name}
          onSave={save}
          onBack={back}
        />
      </ConformanceAutofillScope>,
    );
    click("Autofill all");
    await screen.findByDisplayValue("write");
    fireEvent.change(screen.getByLabelText("Tool"), {
      target: { value: "corrected" },
    });
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      click("Back");
    });
    expect(back).toHaveBeenCalledTimes(1);
    expect(api.saveConformanceCorrections).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "prepared" }),
      { logProbe: { toolName: "corrected" } },
      expect.any(AbortSignal),
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("pins the hosted default account and drops the preview when that default changes", async () => {
    actor.hosted = true;
    const settings = () => (
      <ConformanceAutofillScope {...project}>
        <ConformanceSettings
          server={server}
          serverName={server.name}
          onSave={vi.fn()}
          onBack={vi.fn()}
        />
      </ConformanceAutofillScope>
    );
    const view = render(settings());
    click("Autofill all");
    await screen.findByDisplayValue("write");
    expect(api.autofillConformance.mock.calls[0][0].connectionId).toBe(
      "account",
    );
    fireEvent.change(screen.getByLabelText("Tool"), {
      target: { value: "private correction" },
    });
    actor.defaultAccount = "other";
    view.rerender(settings());
    expect(screen.getByLabelText("Tool")).toHaveValue("");
    expect(api.saveConformanceCorrections).not.toHaveBeenCalled();
    click("Autofill all");
    await screen.findByRole("alert");
    expect(api.autofillConformance.mock.calls[1][0]).toMatchObject({
      probes: {},
      connectionId: "other",
    });
    expect(screen.getByLabelText("Tool")).toHaveValue("");
  });

  it("omits shared defaults without an OAuth account binding and keeps new manual inputs", async () => {
    actor.hosted = true;
    const defaults = {
      logProbe: { toolName: "legacy" },
      tasksProbe: { toolName: "other" },
    };
    render(
      <ConformanceAutofillScope {...project}>
        <ConformanceSetup
          servers={[server]}
          initialServerName={server.name}
          initialVersionPin="auto"
          initialDefaults={{ inputs: defaults, selection: {} }}
          onRun={run}
          onCancel={vi.fn()}
        />
      </ConformanceAutofillScope>,
    );
    fireEvent.change(screen.getByLabelText("Tool"), {
      target: { value: "manual" },
    });
    click("Autofill all");
    await screen.findByText(AUTOFILL_WARNING);
    expect(api.autofillConformance.mock.calls[0][0].probes).toEqual({
      logProbe: { toolName: "manual" },
    });
  });

  it("does not bring old IDs along when a single override is edited", () => {
    const legacy = {
      promptName: "issues",
      arguments: { workspace: "legacy", issue: "old" },
    };
    expect(
      editedInputs(
        { promptOverrides: { one: legacy, two: legacy } },
        {
          promptOverrides: {
            one: {
              ...legacy,
              arguments: { workspace: "legacy", issue: "current" },
            },
            two: legacy,
          },
        },
      ),
    ).toEqual({
      promptOverrides: {
        one: { promptName: "issues", arguments: { issue: "current" } },
      },
    });
  });

  it("drops late drafts when the connection changes", async () => {
    const delayed = deferred<ConformanceAutofillPreview>();
    api.autofillConformance.mockReturnValueOnce(delayed.promise);
    const settings = (time: number) => (
      <ConformanceAutofillScope {...project}>
        <ConformanceSettings
          server={{ ...server, lastConnectionTime: new Date(time) }}
          serverName={server.name}
          onSave={vi.fn()}
          onBack={vi.fn()}
        />
      </ConformanceAutofillScope>
    );
    const view = render(settings(0));
    click("Autofill all");
    view.rerender(settings(1));
    await act(async () => delayed.resolve(preview()));
    expect(screen.getByLabelText("Tool")).toHaveValue("");
    expect(api.autofillConformance.mock.calls[0][1].aborted).toBe(true);
  });

  it.each([true, false])(
    "records an agent decision (%s) without starting an Inspector run",
    async (approve) => {
      actor.search = "?approval=prepared&run=alpha";
      render(
        <ConformanceAutofillScope {...project}>
          {setup}
        </ConformanceAutofillScope>,
      );
      await screen.findByText(AUTOFILL_WARNING);
      expect(screen.queryByText("Autofill all")).toBeNull();
      expect(api.decideConformanceAutofill).not.toHaveBeenCalled();
      click(approve ? "Approve run" : "Decline");
      await screen.findByText(/You can return to your agent/);
      expect(api.decideConformanceAutofill).toHaveBeenCalledWith(
        expect.objectContaining({ planId: "prepared" }),
        approve,
      );
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("never shows another project's prepared inputs", async () => {
    actor.search = "?approval=prepared";
    api.reviewConformanceAutofill.mockResolvedValueOnce(
      preview({ projectId: "other" }),
    );
    render(
      <ConformanceAutofillScope {...project}>{setup}</ConformanceAutofillScope>,
    );
    await screen.findByRole("alert");
    expect(screen.queryByText("Approve run")).toBeNull();
    expect(screen.queryByText("Log a message")).toBeNull();
  });

  it("labels AI failures in live and saved results without changing the verdict", () => {
    render(
      <>
        <AutofilledRunContext.Provider value={approvedRun(preview())}>
          <CheckRow
            check={{ id: "logging", title: "Generated", status: "failed" }}
          />
          <CheckRow
            check={{ id: "scope", title: "Manual", status: "failed" }}
          />
        </AutofilledRunContext.Provider>
        <CheckRow
          check={{
            id: "saved",
            title: "Saved",
            status: "failed",
            aiAutofilled: true,
          }}
        />
        <CheckRow
          check={{
            id: "passed",
            title: "Passed",
            status: "passed",
            aiAutofilled: true,
          }}
        />
      </>,
    );
    expect(screen.getAllByText("AI Autofilled")).toHaveLength(2);
    expect(screen.getAllByText(", failed")).toHaveLength(3);
  });
});
