import { act, StrictMode, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  bundledHostCompatCatalog,
  getCatalogHost,
  getCatalogTemplate,
} from "@mcpjam/sdk/host-compat";
import {
  cloneHostTemplateInput,
  hostConfigDtoToInput,
  emptyHostConfigInputV2,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";
import { canonicalizeHostConfigV2 } from "@mcpjam/sdk/host-config/internal";
import { applyHostTemplate } from "../host-template-defaults";
import { UpdateHostToLatestButton } from "../UpdateHostToLatestButton";
import { toast } from "@/lib/toast";

const liveCatalog = bundledHostCompatCatalog();

vi.mock("@/lib/host-compat/use-host-catalog", async () => {
  const sdk = await vi.importActual<typeof import("@mcpjam/sdk/host-compat")>(
    "@mcpjam/sdk/host-compat",
  );
  return {
    useHostCatalog: () => ({
      status: "live",
      catalog: sdk.bundledHostCompatCatalog(),
      version: 1,
      source: "live",
    }),
  };
});

vi.mock("@/lib/toast", () => ({
  toast: { dismiss: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function catalogDraftFor(
  hostStyle: string,
  themeMode: "light" | "dark" = "light",
) {
  const template = getCatalogTemplate(liveCatalog, hostStyle);
  if (!template) throw new Error(`Missing template for ${hostStyle}`);
  return cloneHostTemplateInput(template, { themeMode });
}

function catalogLabelFor(hostStyle: string) {
  const host = getCatalogHost(liveCatalog, hostStyle);
  if (!host) throw new Error(`Missing catalog host for ${hostStyle}`);
  return host.label;
}

function renderButton(args: {
  initialDraft: HostConfigInputV2;
  initialName?: string;
  savedDraft?: HostConfigInputV2;
  strictMode?: boolean;
  onSaveLatest?: (name: string, draft: HostConfigInputV2) => Promise<boolean>;
  hostLoaded?: boolean;
  saveInFlight?: boolean;
}) {
  const draftRef: { current: HostConfigInputV2 } = {
    current: args.initialDraft,
  };
  const nameRef: { current: string } = {
    current: args.initialName ?? "Custom Host",
  };
  const setDraftRef: {
    current: (next: HostConfigInputV2) => void;
  } = { current: () => undefined };
  const onSaveLatest = args.onSaveLatest ?? vi.fn().mockResolvedValue(true);

  function Harness() {
    const [draft, setDraft] = useState(args.initialDraft);
    const [name] = useState(nameRef.current);
    setDraftRef.current = setDraft;
    draftRef.current = draft;
    nameRef.current = name;
    return (
      <UpdateHostToLatestButton
        hostId="host-test"
        draft={draft}
        savedDraft={args.savedDraft}
        hostDisplayName={name}
        onDraftChange={(updater) =>
          setDraft((prev) => {
            const next = updater(prev);
            draftRef.current = next;
            return next;
          })
        }
        onSaveLatest={onSaveLatest}
        hostLoaded={args.hostLoaded ?? true}
        saveInFlight={args.saveInFlight ?? false}
      />
    );
  }

  const utils = render(
    args.strictMode ? (
      <StrictMode>
        <Harness />
      </StrictMode>
    ) : (
      <Harness />
    ),
  );
  return {
    draftRef,
    nameRef,
    onSaveLatest,
    setDraft: (next: HostConfigInputV2) => setDraftRef.current(next),
    ...utils,
  };
}

describe("UpdateHostToLatestButton", () => {
  it("does not offer an update for a custom name or agent resources alone", () => {
    const current = {
      ...catalogDraftFor("chatgpt"),
      modelId: "custom-model",
      systemPrompt: "Keep my instructions",
      temperature: 0.2,
      computer: { kind: "personal" as const, workdir: "/workspace/qa" },
      builtInToolIds: ["bash"],
      serverIds: ["server-qa"],
    };
    renderButton({
      initialDraft: current,
      initialName: "Defaults Baseline QA",
    });
    expect(toast.info).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: /update to latest/i }),
    ).toBeDisabled();
  });

  it("turns resources back on when the latest client has them on", async () => {
    const latest = catalogDraftFor("claude-desktop");
    expect(latest.mcpProfile?.modelResources).toEqual({
      list: true,
      templates: false,
      read: true,
      omitUiFromLists: true,
    });
    const ui = renderButton({
      initialDraft: {
        ...latest,
        mcpProfile: {
          ...latest.mcpProfile,
          profileVersion: 1,
          modelResources: {
            list: false,
            templates: false,
            read: false,
            omitUiFromLists: true,
          },
        },
      },
    });
    // A saved value that differs may be the user's own edit: the button works,
    // but nothing pops up.
    expect(toast.info).not.toHaveBeenCalled();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /update to latest/i }));
    expect(ui.draftRef.current.mcpProfile?.modelResources).toEqual(
      latest.mcpProfile?.modelResources,
    );
    expect(toast.success).toHaveBeenCalledWith("Updated to latest");
    expect(
      screen.getByRole("button", { name: /update to latest/i }),
    ).toBeDisabled();
  });

  it("matches the latest client settings and keeps what the user brought", async () => {
    const latest = catalogDraftFor("chatgpt", "dark");
    const brought = {
      modelId: "custom-model",
      systemPrompt: "Keep my instructions",
      temperature: 0.2,
      requireToolApproval: !latest.requireToolApproval,
      computer: { kind: "personal" as const, workdir: "/workspace/qa" },
      builtInToolIds: ["bash"],
      serverIds: ["server-qa"],
      optionalServerIds: ["server-optional"],
      serverConnectionOverrides: {
        "server-qa": { requestTimeoutOverride: 4321 },
      },
    };
    const initial: HostConfigInputV2 = {
      ...latest,
      ...brought,
      respectToolVisibility: !latest.respectToolVisibility,
      progressiveToolDiscovery: !latest.progressiveToolDiscovery,
      connectionDefaults: {
        headers: { "x-qa": "mine" },
        requestTimeout: 4321,
      },
      clientCapabilities: { experimental: {}, custom: [] },
      hostCapabilitiesOverride: { serverTools: false },
      hostContext: { theme: "dark", locale: "xx" },
      mcpProfile: {
        profileVersion: 1,
        paginationTraversal: "firstPageOnly",
        apps: {
          mcpAppsOverrides: { availableDisplayModes: ["inline"] },
          pluginExtensions: { enabled: false, capabilities: { forms: true } },
        },
      },
    };
    const untouched = structuredClone(initial);
    const expected: HostConfigInputV2 = {
      ...latest,
      ...brought,
      connectionDefaults: {
        ...latest.connectionDefaults,
        headers: { ...latest.connectionDefaults.headers, "x-qa": "mine" },
      },
    };
    const ui = renderButton({
      initialDraft: initial,
      initialName: "My QA client",
    });
    expect(ui.onSaveLatest).not.toHaveBeenCalled();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /update to latest/i }));
    expect(ui.draftRef.current).toEqual(expected);
    expect(ui.nameRef.current).toBe("My QA client");
    expect(ui.onSaveLatest).toHaveBeenCalledExactlyOnceWith(
      "My QA client",
      expected,
    );
    expect(initial).toEqual(untouched);
    expect(
      screen.getByRole("button", { name: /update to latest/i }),
    ).toBeDisabled();
  });

  it("preserves the current model selection and a deliberately detached computer", async () => {
    const latest = catalogDraftFor("chatgpt");
    const initial: HostConfigInputV2 = {
      ...latest,
      modelId: "openai/gpt-5.6-luna",
      modelSelection: {
        modelId: "openai/gpt-5.6-luna",
        source: "org",
        connectionRef: { kind: "orgProvider", id: "orgprov_qa" },
        nativeModelId: "gpt-5.6-luna",
        fallback: { provider: "none", model: "none" },
      },
      computer: undefined,
      harness: undefined,
      agentLoop: "codex",
      browserProfileId: "browser-qa",
      mcpProfile: undefined,
    };
    const ui = renderButton({ initialDraft: initial, initialName: "Org QA" });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /update to latest/i }));
    expect(ui.draftRef.current.modelSelection).toEqual(initial.modelSelection);
    expect(ui.draftRef.current.computer).toBeUndefined();
    expect(ui.draftRef.current.harness).toBeUndefined();
    expect(ui.draftRef.current.agentLoop).toBe("codex");
    expect(ui.draftRef.current.browserProfileId).toBe("browser-qa");
    expect(ui.onSaveLatest).toHaveBeenCalledOnce();
  });

  it("keeps an unsuccessful update as an unsaved draft and does not report success", async () => {
    const initial = { ...catalogDraftFor("chatgpt"), mcpProfile: undefined };
    const onSaveLatest = vi.fn().mockResolvedValue(false);
    const ui = renderButton({ initialDraft: initial, onSaveLatest });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /update to latest/i }));
    expect(onSaveLatest).toHaveBeenCalledOnce();
    expect(
      ui.draftRef.current.mcpProfile?.apps?.pluginExtensions?.capabilities
        ?.mentions,
    ).toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("offers the same missing defaults only once across Strict Mode and local edits", async () => {
    const initial = { ...catalogDraftFor("chatgpt"), mcpProfile: undefined };
    const ui = renderButton({
      initialDraft: initial,
      savedDraft: initial,
      strictMode: true,
    });
    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(1));
    const [, options] = vi.mocked(toast.info).mock.calls[0];
    expect(options?.description).toBe(
      `Match the latest ${catalogLabelFor("chatgpt")} settings. Your model, instructions and servers stay.`,
    );
    await act(async () => options?.action?.onClick());
    act(() =>
      ui.setDraft({ ...ui.draftRef.current, modelId: "changed-model" }),
    );
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(ui.onSaveLatest).toHaveBeenCalledOnce();
  });

  it("does not offer an update for unsaved host style changes", () => {
    const saved = catalogDraftFor("chatgpt");
    renderButton({
      initialDraft: { ...saved, hostStyle: "mistral" },
      savedDraft: saved,
    });
    expect(toast.info).not.toHaveBeenCalled();
  });

  it.each([{ hostLoaded: false }, { saveInFlight: true }])(
    "waits for the host and saves already in flight: %j",
    (state) => {
      renderButton({
        initialDraft: { ...catalogDraftFor("chatgpt"), mcpProfile: undefined },
        ...state,
      });
      expect(
        screen.getByRole("button", { name: /update to latest/i }),
      ).toBeDisabled();
    },
  );

  it.each(
    Object.keys(liveCatalog.hostsById).filter((hostStyle) =>
      getCatalogTemplate(liveCatalog, hostStyle),
    ),
  )("has nothing left to update once %s is saved", (hostStyle) => {
    const latest = getCatalogTemplate(liveCatalog, hostStyle);
    const updated = applyHostTemplate(latest, {
      ...catalogDraftFor(hostStyle),
      mcpProfile: undefined,
    });
    const saved = hostConfigDtoToInput({
      ...cloneHostTemplateInput(canonicalizeHostConfigV2(updated)),
      id: "saved-config",
      schemaVersion: 2,
    });

    renderButton({
      initialDraft: saved,
      initialName: catalogLabelFor(hostStyle),
    });
    const button = screen.getByRole("button", { name: "Update to latest" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "You're up to date");
    expect(toast.info).not.toHaveBeenCalled();
  });
});
