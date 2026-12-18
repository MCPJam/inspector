import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HostStyledShell } from "../host-styled-shell";
import { useActiveMcpProfile } from "@/contexts/active-mcp-profile-context";
import { useActiveHostCapsResolver } from "@/contexts/active-host-client-capabilities-context";
import { useScenarioHostCapabilitiesOverride } from "@/contexts/scenario-client-capabilities-override-context";
import {
  useScenarioChatUiOverride,
  useScenarioHostStyle,
  useScenarioHostTheme,
} from "@/contexts/scenario-client-style-context";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { getScenarioShellStyle } from "@/lib/scenario-client-style";
import type { HostSnapshot } from "@/lib/host-snapshot";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import { resolveEffectiveClientCapabilities } from "@/lib/effective-client";
import { HOSTED_MODE } from "@/lib/config";
import { AppStateProvider } from "@/state/app-state-context";
import type { AppState } from "@/state/app-types";

vi.mock("@/lib/host-compat/use-host-catalog", () => ({
  useHostCatalog: () => ({ catalog: null }),
}));

function Probe() {
  const values = {
    style: useScenarioHostStyle(),
    theme: useScenarioHostTheme(),
    chatUi: useScenarioChatUiOverride(),
    capabilities: useScenarioHostCapabilitiesOverride(),
    profile: useActiveMcpProfile(),
    clientCapabilities: useActiveHostCapsResolver()(),
  };
  return <output data-testid="host-values">{JSON.stringify(values)}</output>;
}

function ServerCapsProbe({ serverId }: { serverId: string }) {
  const capabilities = useActiveHostCapsResolver()(serverId);
  return (
    <output data-testid={`caps-${serverId}`}>
      {JSON.stringify(capabilities)}
    </output>
  );
}

const readCaps = (serverId: string) =>
  JSON.parse(screen.getByTestId(`caps-${serverId}`).textContent!);

describe("HostStyledShell", () => {
  it("provides the full snapshot and saved client capabilities", () => {
    const snapshot = {
      hostStyle: "claude",
      chatUiOverride: { label: "Support client" },
      hostCapabilitiesOverride: { tools: {} },
      mcpProfile: { version: 1 },
    } as HostSnapshot;
    const clientCapabilities = { extensions: { "test/saved-capability": {} } };
    const { container } = render(
      <PreferencesStoreProvider themeMode="light" themePreset="default">
        <HostStyledShell
          hostSnapshot={snapshot}
          activeHost={{ clientCapabilities } as HostConfigDtoV2}
          servers={null}
          className="h-full"
        >
          <Probe />
        </HostStyledShell>
      </PreferencesStoreProvider>,
    );
    expect(
      JSON.parse(screen.getByTestId("host-values").textContent!),
    ).toMatchObject({
      style: "claude",
      theme: "light",
      chatUi: snapshot.chatUiOverride,
      capabilities: snapshot.hostCapabilitiesOverride,
      profile: snapshot.mcpProfile,
      clientCapabilities,
    });
    const shell = container.querySelector<HTMLElement>(
      "[data-host-style='claude']",
    )!;
    expect(shell).toHaveClass(
      "scenario-host-shell",
      "app-theme-scope",
      "h-full",
    );
    expect(shell).not.toHaveClass("overflow-hidden");
    expect(shell.style.getPropertyValue("--background")).toBe(
      getScenarioShellStyle("claude", "light")["--background"],
    );
  });

  it.each([undefined, null, "light", "dark"] as const)(
    "resolves theme %s consistently with preference dark",
    (themeMode) => {
      const { container } = render(
        <PreferencesStoreProvider themeMode="dark" themePreset="default">
          <HostStyledShell
            hostSnapshot={{ hostStyle: "chatgpt" }}
            activeHost={null}
            servers={null}
            themeMode={themeMode}
          >
            <Probe />
          </HostStyledShell>
        </PreferencesStoreProvider>,
      );
      const effective = themeMode ?? "dark";
      const shell = container.querySelector<HTMLElement>("[data-host-style]")!;
      expect(shell.classList.contains("dark")).toBe(effective === "dark");
      expect(
        JSON.parse(screen.getByTestId("host-values").textContent!).theme,
      ).toBe(themeMode === null ? null : effective);
      expect(shell.style.getPropertyValue("--background")).toBe(
        getScenarioShellStyle("chatgpt", effective)["--background"],
      );
    },
  );

  it("keeps the app theme preset on its own dark scope", () => {
    const { container } = render(
      <PreferencesStoreProvider themeMode="dark" themePreset="graphite">
        <HostStyledShell hostSnapshot={null} activeHost={null} servers={null}>
          <Probe />
        </HostStyledShell>
      </PreferencesStoreProvider>,
    );
    const shell = container.querySelector<HTMLElement>("[data-host-style]")!;
    expect(shell).toHaveClass("app-theme-scope", "dark");
    expect(shell).toHaveAttribute("data-theme-preset", "graphite");
  });

  it("clears inherited overrides for an explicit generic shell", () => {
    render(
      <PreferencesStoreProvider themeMode="light" themePreset="default">
        <HostStyledShell
          hostSnapshot={{
            hostStyle: "claude",
            chatUiOverride: { label: "Outer" },
          }}
          activeHost={null}
          servers={null}
        >
          <HostStyledShell hostSnapshot={null} activeHost={null} servers={null}>
            <Probe />
          </HostStyledShell>
        </HostStyledShell>
      </PreferencesStoreProvider>,
    );
    expect(
      JSON.parse(screen.getByTestId("host-values").textContent!),
    ).toMatchObject({ style: "mcpjam" });
    expect(
      JSON.parse(screen.getByTestId("host-values").textContent!).chatUi,
    ).toBeUndefined();
  });

  describe("with capabilities from its caller", () => {
    const host = {
      clientCapabilities: { extensions: { "test/host-capability": {} } },
    } as HostConfigDtoV2;
    const ownCapabilities = { extensions: { "test/server-capability": {} } };
    const servers = {
      own: { config: { clientCapabilities: ownCapabilities } },
      plain: { config: {} },
    };
    // What `initialize` advertises for the server, as the probe prints it.
    const initialize = (serverConfig: object | null) =>
      JSON.parse(
        JSON.stringify(
          resolveEffectiveClientCapabilities({
            host,
            serverConfig,
            localFormSupport: !HOSTED_MODE,
          }),
        ),
      );

    it("resolves each server as initialize does", () => {
      render(
        <PreferencesStoreProvider themeMode="light" themePreset="default">
          <HostStyledShell
            hostSnapshot={{ hostStyle: "claude" }}
            activeHost={host}
            servers={servers}
          >
            <ServerCapsProbe serverId="own" />
            <ServerCapsProbe serverId="plain" />
            <ServerCapsProbe serverId="unsaved" />
          </HostStyledShell>
        </PreferencesStoreProvider>,
      );
      expect(readCaps("own")).toEqual(initialize(servers.own.config));
      expect(readCaps("own").extensions).toEqual(ownCapabilities.extensions);
      expect(readCaps("plain")).toEqual(initialize(servers.plain.config));
      expect(readCaps("unsaved")).toEqual(initialize(null));
    });

    it("reads no servers from app state", () => {
      const appState = { servers } as unknown as AppState;
      render(
        <AppStateProvider appState={appState}>
          <PreferencesStoreProvider themeMode="light" themePreset="default">
            <HostStyledShell
              hostSnapshot={{ hostStyle: "claude" }}
              activeHost={host}
              servers={null}
            >
              <ServerCapsProbe serverId="own" />
            </HostStyledShell>
          </PreferencesStoreProvider>
        </AppStateProvider>,
      );
      expect(readCaps("own")).toEqual(initialize(null));
    });
  });
});
