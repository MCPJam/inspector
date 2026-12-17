import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// `vi` is used by the "'Match host preset' chip" test below; the rest
// of the file uses the harness's stateful setDraft instead of a mock.
void vi;
import {
  emptyHostConfigInputV2,
  type HostConfigInputV2,
} from "@/lib/client-config-v2";
import {
  bundledHostCompatCatalog,
  getCatalogTemplate,
} from "@mcpjam/sdk/host-compat";
import { AppsExtensionTab, appsToJson, applyJsonToDraft } from "../AppsExtensionTab";

/**
 * Component-level coverage for the SEP-1865 `app.*` matrix UI added in
 * the foundation series. The resolver, merge helper, and JSON round-
 * trip are already exhaustively covered in
 * `client-config-v2.test.ts` and `AppsExtensionTab.sandbox.test.ts`;
 * here we only assert that clicks on the structured matrix produce the
 * expected sparse-override edits on the draft.
 */
/**
 * Render `AppsExtensionTab` with a managed draft that re-renders on
 * `onDraftChange`. The internal mutation must trigger a React re-render
 * so the matrix UI sees override edits applied before the next click —
 * a static draft would let stale state shadow the second user action.
 */
function renderMatrix(initial?: Partial<HostConfigInputV2>) {
  const draftRef: { current: HostConfigInputV2 } = {
    current: emptyHostConfigInputV2({ hostStyle: "claude", ...initial }),
  };
  function Harness({ initialDraft }: { initialDraft: HostConfigInputV2 }) {
    const [draft, setDraft] = useState<HostConfigInputV2>(initialDraft);
    draftRef.current = draft;
    return (
      <AppsExtensionTab
        draft={draft}
        onDraftChange={(updater) =>
          setDraft((prev) => {
            const next = updater(prev);
            draftRef.current = next;
            return next;
          })
        }
        attention={[]}
      />
    );
  }
  const utils = render(<Harness initialDraft={draftRef.current} />);
  return { draftRef, ...utils };
}

async function expandMcpAppsDimensions(
  user: ReturnType<typeof userEvent.setup>
) {
  await user.click(screen.getByRole("button", { name: /MCP App support/i }));
}

describe("AppsExtensionTab — McpAppsCapabilityMatrix", () => {
  it.each(["fullscreen", "Accept"])("keeps delivery off when clearing %s last", async (mode) => {
    const user = userEvent.setup();
    renderMatrix();
    await expandMcpAppsDimensions(user);
    await user.click(screen.getByRole("switch", { name: "Advertise MCP App support" }));
    const acceptance = screen.getByRole("switch", { name: "ui/update-model-context (widget → host)" });
    const delivery = screen.getByRole("switch", { name: "ui/update-model-context (host → model)" });
    await user.click(acceptance);
    await user.click(delivery);
    await user.click(screen.getByRole("button", { name: mode }));
    await user.click(acceptance);
    await user.click(screen.getByRole("button", { name: mode === "Accept" ? "Decline" : mode }));
    await user.click(acceptance);
    expect(delivery).toBeEnabled();
    expect(delivery).not.toBeChecked();
  });

  it("retains the delivery preference without advertising it to the widget", async () => {
    const user = userEvent.setup();
    const { draftRef } = renderMatrix();
    await expandMcpAppsDimensions(user);
    const acceptance = screen.getByRole("switch", { name: "ui/update-model-context (widget → host)" });
    const delivery = screen.getByRole("switch", { name: "ui/update-model-context (host → model)" });
    expect(acceptance).toBeChecked();
    expect(delivery).toBeChecked();
    await user.click(delivery);
    const draft = draftRef.current;
    expect(draft.mcpProfile?.apps?.mcpAppsOverrides).toEqual({ contextDelivery: false });
    const json = appsToJson(draft);
    expect(json.hostCapabilities?.updateModelContext).toBeDefined();
    expect(json.hostCapabilities).not.toHaveProperty("contextDelivery");
    expect(applyJsonToDraft(json, draft)?.mcpProfile).toEqual(draft.mcpProfile);
    await user.click(acceptance);
    expect(delivery).toBeDisabled();
    expect(appsToJson(draftRef.current).hostCapabilities?.updateModelContext).toBeUndefined();
    await user.click(acceptance);
    expect(delivery).toBeEnabled();
    expect(delivery).not.toBeChecked();
    await user.click(delivery);
    expect(draftRef.current.mcpProfile?.apps?.mcpAppsOverrides).toBeUndefined();
  });

  it("keeps widget listing independent from reads after saving and reopening", async () => {
    const user = userEvent.setup();
    const { draftRef, unmount } = renderMatrix();
    await expandMcpAppsDimensions(user);
    const listing = () => screen.getByRole("switch", { name: "resources/list(from widget)" });
    const reads = () => screen.getByRole("switch", { name: "serverResources" });
    const row = screen.getByTestId("mcp-apps-dimension-serverResourcesList");
    expect(row).toHaveTextContent("resources/list(from widget)");
    expect(row).toHaveAttribute("title", "Allow widgets to list server resources using resources/list.");
    expect(row.previousElementSibling).toContainElement(reads());
    expect(listing()).toBeChecked();
    await user.click(reads());
    expect(listing()).toBeChecked();
    expect(reads()).not.toBeChecked();
    unmount();
    renderMatrix(draftRef.current);
    await expandMcpAppsDimensions(user);
    expect(listing()).toBeChecked();
    expect(reads()).not.toBeChecked();
    await user.click(listing());
    await user.click(reads());
    expect(listing()).not.toBeChecked();
    expect(reads()).toBeChecked();
  });

  it("round trips message declarations independently of tool results", async () => {
    const user = userEvent.setup();
    const { draftRef } = renderMatrix({ hostStyle: "chatgpt" });
    const audio = screen.getByRole("switch", { name: "ui/message (Audio)" });
    expect(audio).not.toBeChecked();
    await user.click(audio);
    const draft = draftRef.current;
    expect(draft.mcpProfile?.apps?.mcpAppsOverrides).toEqual({
      messageContent: { audio: true },
    });
    const json = appsToJson(draft);
    expect(json.hostCapabilities?.message).toEqual({
      text: {}, image: {}, resource: {}, resourceLink: {}, audio: {},
    });
    expect(applyJsonToDraft(json, draft)?.mcpProfile).toEqual(draft.mcpProfile);
    await expandMcpAppsDimensions(user);
    const master = within(screen.getByTestId("mcp-apps-dimension-message")).getByRole("switch");
    await user.click(master);
    expect(audio).toBeDisabled();
    expect(appsToJson(draftRef.current).hostCapabilities?.message).toBeUndefined();
    await user.click(master);
    expect(audio).toBeChecked();
  });

  it("can remove all message types without changing the preset or tool results", async () => {
    const user = userEvent.setup();
    const { draftRef } = renderMatrix({ hostStyle: "chatgpt" });
    for (const label of ["Text", "Image", "Embedded resource", "Resource link"]) {
      await user.click(screen.getByRole("switch", { name: `ui/message (${label})` }));
    }
    expect(appsToJson(draftRef.current).hostCapabilities?.message).toEqual({});
    expect(draftRef.current.mcpProfile?.apps?.mcpAppsOverrides?.toolResult).toBeUndefined();
    await user.click(screen.getByRole("switch", { name: "ui/message (Text)" }));
    expect(appsToJson(draftRef.current).hostCapabilities?.message).toEqual({ text: {} });
  });

  it("renders the MCP App support section header", () => {
    renderMatrix();
    expect(screen.getByText("MCP App support")).toBeInTheDocument();
  });

  it("does not show Preset hints on matrix rows", () => {
    renderMatrix();
    expect(screen.queryByText(/^Preset:/)).toBeNull();
  });

  it("hides the header subline when no override is set", () => {
    renderMatrix();
    expect(screen.queryByText(/enabled$/)).toBeNull();
    expect(screen.queryByText(/Matches host style preset/)).toBeNull();
  });

  it("renders the availableDisplayModes cluster with Claude's probed preset", async () => {
    const user = userEvent.setup();
    renderMatrix();
    await expandMcpAppsDimensions(user);
    // Claude advertises inline + fullscreen; pip is unavailable.
    const cluster = screen.getByTestId(
      "mcp-apps-dimension-availableDisplayModes"
    );
    for (const mode of ["inline", "fullscreen"] as const) {
      const button = within(cluster).getByRole("button", { name: mode });
      // Selected modes use the same primary color as the adjacent switches.
      expect(button.className).toMatch(/bg-primary/);
    }
    expect(
      within(cluster).getByRole("button", { name: "pip" }).className
    ).not.toMatch(/bg-primary/);
  });

  it("toggling a boolean dimension produces a sparse override on the draft", async () => {
    const user = userEvent.setup();
    const { draftRef } = renderMatrix();
    await expandMcpAppsDimensions(user);
    // toolInputPartial is on by default in Claude's preset; toggling
    // the switch should write `false` to mcpAppsOverrides.
    const row = screen.getByTestId("mcp-apps-dimension-toolInputPartial");
    const toggle = within(row).getByRole("switch");
    await user.click(toggle);
    expect(draftRef.current.mcpProfile?.apps?.mcpAppsOverrides).toEqual({
      toolInputPartial: false,
    });
  });

  it("toggling back to the preset value drops the override key (sparse on save)", async () => {
    const user = userEvent.setup();
    const { draftRef } = renderMatrix();
    await expandMcpAppsDimensions(user);
    const row = screen.getByTestId("mcp-apps-dimension-toolInputPartial");
    const toggle = within(row).getByRole("switch");
    await user.click(toggle); // off (override)
    await user.click(toggle); // back on (matches preset → drop key)
    // Override block collapses to undefined (helper drops empty
    // objects on the draft).
    expect(draftRef.current.mcpProfile?.apps?.mcpAppsOverrides).toBeUndefined();
  });

  it("reverting the last matrix override returns the draft to its original profile state (no dirty empty envelope)", async () => {
    // Regression: setMcpAppsOverridesOnDraft used to leave
    // `{ profileVersion: 1, apps: {} }` behind after the last
    // override was cleared. `hostConfigInputsEqual` treats that as
    // distinct from `undefined`, so the draft stayed dirty while the
    // matrix said "Matches host style preset". Toggling a row and
    // toggling it back must round-trip the draft exactly.
    const user = userEvent.setup();
    const { draftRef } = renderMatrix();
    await expandMcpAppsDimensions(user);
    expect(draftRef.current.mcpProfile).toBeUndefined();
    const row = screen.getByTestId("mcp-apps-dimension-toolInputPartial");
    const toggle = within(row).getByRole("switch");
    await user.click(toggle); // off (override)
    await user.click(toggle); // back on → matrix clean
    // Profile must collapse back to undefined — no synthesized
    // `{ profileVersion: 1, apps: {} }` left behind.
    expect(draftRef.current.mcpProfile).toBeUndefined();
  });

  it("preserves sibling apps fields when clearing the last matrix override", async () => {
    // Counter-test: the empty-collapse must NOT drop unrelated
    // `apps.*` siblings. If the user has a `compatRuntime` block
    // alongside, removing all matrix overrides leaves apps.{compat,
    // sandbox, uiInitialize} intact and clears only mcpAppsOverrides.
    const user = userEvent.setup();
    const { draftRef } = renderMatrix({
      mcpProfile: {
        profileVersion: 1,
        apps: {
          compatRuntime: { openaiApps: false },
          mcpAppsOverrides: { toolInputPartial: false },
        },
      },
    });
    await expandMcpAppsDimensions(user);
    const row = screen.getByTestId("mcp-apps-dimension-toolInputPartial");
    const toggle = within(row).getByRole("switch");
    await user.click(toggle); // back to preset → drop the override key
    expect(draftRef.current.mcpProfile?.apps?.mcpAppsOverrides).toBeUndefined();
    expect(draftRef.current.mcpProfile?.apps?.compatRuntime?.openaiApps).toBe(
      false
    );
  });

  it("renders the master advertise switch in the header", () => {
    renderMatrix();
    expect(
      screen.getByRole("switch", { name: "Advertise MCP App support" })
    ).toBeChecked();
  });

  it("renders all matrix dimensions in one flat list", async () => {
    const user = userEvent.setup();
    renderMatrix();
    await expandMcpAppsDimensions(user);
    expect(
      screen.getByTestId("mcp-apps-dimension-sandboxPermissions")
    ).toBeInTheDocument();
    expect(screen.queryByText("ADVANCED")).toBeNull();
    expect(screen.queryByText(/Notifications & capabilities/i)).toBeNull();
  });

  it("clicking a display mode in the cluster updates the allowlist on the draft", async () => {
    const user = userEvent.setup();
    const { draftRef } = renderMatrix();
    await expandMcpAppsDimensions(user);
    // Claude's preset is [inline, fullscreen]. Click "pip" to add it.
    const cluster = screen.getByTestId(
      "mcp-apps-dimension-availableDisplayModes"
    );
    await user.click(within(cluster).getByRole("button", { name: "pip" }));
    expect(
      draftRef.current.mcpProfile?.apps?.mcpAppsOverrides?.availableDisplayModes
    ).toEqual(["inline", "fullscreen", "pip"]);
  });

  it("force-enables inline when the user unchecks the last enabled mode", async () => {
    const user = userEvent.setup();
    const { draftRef } = renderMatrix({ hostStyle: "copilot" });
    await expandMcpAppsDimensions(user);
    // Copilot preset is already ["fullscreen"]; unchecking it should
    // coerce to ["inline"] (matrix invariant — never empty).
    const cluster = screen.getByTestId(
      "mcp-apps-dimension-availableDisplayModes"
    );
    await user.click(
      within(cluster).getByRole("button", { name: "fullscreen" })
    );
    expect(
      draftRef.current.mcpProfile?.apps?.mcpAppsOverrides?.availableDisplayModes
    ).toEqual(["inline"]);
  });
});

describe("AppsExtensionTab — McpAppsCapabilityMatrix legacy-override migration", () => {
  it("displays a legacy hostCapabilitiesOverride as a virtually-migrated matrix (effective values reflect what the resolver advertises)", async () => {
    const user = userEvent.setup();
    // Regression (Codex Bot on #2236): if the draft has legacy
    // `hostCapabilitiesOverride` and no `mcpAppsOverrides`, the matrix
    // UI must reflect the legacy values — otherwise the first toggle
    // would write a sparse override relative to the bare preset, and
    // the resolver would silently flip every other legacy-overridden
    // dimension back to the preset.
    const draft = emptyHostConfigInputV2({ hostStyle: "claude" });
    // Legacy override stripped serverResources + logging (advertise
    // neither). Matrix UI must reflect both as off.
    draft.hostCapabilitiesOverride = {
      openLinks: {},
      serverTools: {},
      updateModelContext: { text: {} },
      message: { text: {} },
    };
    render(
      <AppsExtensionTab draft={draft} onDraftChange={() => {}} attention={[]} />
    );
    await expandMcpAppsDimensions(user);
    const serverResources = screen.getByTestId(
      "mcp-apps-dimension-serverResources"
    );
    expect(within(serverResources).getByRole("switch")).not.toBeChecked();
    const logging = screen.getByTestId("mcp-apps-dimension-logging");
    expect(within(logging).getByRole("switch")).not.toBeChecked();
  });

  it("migrates legacy → matrix on the first row toggle and clears the legacy field", async () => {
    // The key write-side fix: when the user toggles a single row on a
    // legacy-only draft, the migration runs first so the user's edit
    // doesn't silently drop the other legacy-overridden dimensions.
    // Post-edit the legacy field is cleared (matrix becomes the new
    // source of truth) and `mcpAppsOverrides` reflects legacy +
    // user's edit, not just user's edit.
    const user = userEvent.setup();
    const { draftRef } = renderMatrix({
      hostStyle: "claude",
      hostCapabilitiesOverride: {
        openLinks: {},
        serverTools: {},
        // serverResources, logging, updateModelContext, message all
        // stripped — legacy says "advertise none of those four".
      },
    });
    // Sanity: legacy is set, matrix is absent.
    expect(draftRef.current.hostCapabilitiesOverride).toBeDefined();
    expect(draftRef.current.mcpProfile?.apps?.mcpAppsOverrides).toBeUndefined();
    await expandMcpAppsDimensions(user);
    const row = screen.getByTestId("mcp-apps-dimension-toolInputPartial");
    await user.click(within(row).getByRole("switch"));
    // Legacy cleared.
    expect(draftRef.current.hostCapabilitiesOverride).toBeUndefined();
    // Matrix now carries the migrated legacy PLUS the new edit. The
    // other legacy-overridden dimensions are NOT silently lost.
    const matrix = draftRef.current.mcpProfile?.apps?.mcpAppsOverrides;
    expect(matrix).toMatchObject({
      serverResources: false,
      logging: false,
      updateModelContext: false,
      message: false,
      toolInputPartial: false, // the user's edit
    });
  });
});

describe("AppsExtensionTab — master-toggle round-trip", () => {
  it("toggling Inject window.openai on then off returns the draft to its original profile state", async () => {
    // Regression: setCompatRuntimeOnDraft used to leave an explicit
    // `compatRuntime: { openaiApps: false }` block on the envelope after
    // toggle-on then toggle-off on a preset-off host (e.g. Claude). The
    // dirty check treats that as distinct from the saved `mcpProfile:
    // undefined`, so the save button stayed lit.
    const user = userEvent.setup();
    const { draftRef } = renderMatrix();
    expect(draftRef.current.mcpProfile).toBeUndefined();
    const toggle = screen.getByRole("switch", {
      name: "Inject window.openai",
    });
    await user.click(toggle); // on (write override)
    await user.click(toggle); // off (matches preset → clear)
    expect(draftRef.current.mcpProfile).toBeUndefined();
  });

  it("toggling Advertise MCP App support off then on returns clientCapabilities.extensions to its original shape", async () => {
    // Regression: withoutMcpUiExtension used to write `extensions: {}`
    // unconditionally; if the saved baseline matched the preset's
    // extensions exactly, toggling off then on must restore the same
    // shape — otherwise the dirty check trips on a structural diff.
    const user = userEvent.setup();
    const { draftRef } = renderMatrix();
    const original = JSON.parse(
      JSON.stringify(draftRef.current.clientCapabilities ?? {})
    );
    const toggle = screen.getByRole("switch", {
      name: "Advertise MCP App support",
    });
    await user.click(toggle); // off
    await user.click(toggle); // back on
    expect(draftRef.current.clientCapabilities).toEqual(original);
  });

  it("toggling Mistral MCP App support off then on restores the normalized MCP UI extension", async () => {
    const user = userEvent.setup();
    const mistralTemplate = getCatalogTemplate(
      bundledHostCompatCatalog(),
      "mistral"
    );
    if (!mistralTemplate) throw new Error("Missing Mistral catalog template");
    const { draftRef } = renderMatrix(mistralTemplate);
    const original = JSON.parse(
      JSON.stringify(draftRef.current.clientCapabilities ?? {})
    );
    const toggle = screen.getByRole("switch", {
      name: "Advertise MCP App support",
    });

    await user.click(toggle); // off
    expect(draftRef.current.clientCapabilities).toEqual({ extensions: {} });

    await user.click(toggle); // back on
    expect(draftRef.current.clientCapabilities).toEqual(original);
  });
});
