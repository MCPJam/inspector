import { describe, expect, it } from "vitest";
import {
  APP_TEMPLATE_IDS,
  FLAG_GATED_HOST_IDS,
  excludedFlagGatedHostIds,
  filterHostsByFeatureFlags,
  filterProfilesByFeatureFlags,
  filterReportsByFeatureFlags,
  hostFeatureFlagState,
  isHostVisibleByFeatureFlags,
  type HostFeatureVisibility,
} from "../feature-visibility";

/**
 * This module is the ONLY thing standing between an unlaunched host and every
 * user, on six surfaces at once. Two failure directions matter and they are not
 * symmetric: showing a gated host to someone outside the launch audience is a
 * leak, while hiding an ungated host makes a shipped product vanish.
 */
const ALL_ON: HostFeatureVisibility = {
  claudeCode: true,
  codex: true,
  cursorCli: true,
  copilotCli: true,
  openCode: true,
  webClients: true,
};
const ALL_OFF: HostFeatureVisibility = {
  claudeCode: false,
  codex: false,
  cursorCli: false,
  copilotCli: false,
  openCode: false,
  webClients: false,
};

describe("which hosts are gated at all", () => {
  it("blocks app templates in pickers and deep links without hiding emulated clients", () => {
    for (const vendor of ["claude", "chatgpt"]) {
      for (const os of ["macos", "windows", "ios", "android"]) {
        const id = `app-${vendor}-${os}`;
        expect(hostFeatureFlagState(id, ALL_ON)).toBe(false);
        expect(filterHostsByFeatureFlags([{ id }], ALL_ON)).toEqual([]);
      }
      for (const suffix of ["desktop", "ios", "android"]) {
        expect(hostFeatureFlagState(`${vendor}-${suffix}`, ALL_OFF)).toBe(true);
      }
    }
  });

  it("gates the Cursor CLI host and NOT the emulated cursor template", () => {
    // The trap this file is worth the most for. `cursor` is the IDE chat-panel
    // host style, ungated and shipped for months; `cursor-cli` is the new
    // runtime. A gate keyed on the wrong id either leaks the new host or
    // deletes the old one from every picker.
    expect(FLAG_GATED_HOST_IDS.has("cursor-cli")).toBe(true);
    expect(FLAG_GATED_HOST_IDS.has("cursor")).toBe(false);
  });

  it("gates OpenCode behind its own flag, hidden where a surface does not pass it", () => {
    expect(isHostVisibleByFeatureFlags("opencode", ALL_ON)).toBe(true);
    expect(
      isHostVisibleByFeatureFlags("opencode", { ...ALL_ON, openCode: false }),
    ).toBe(false);
    const { openCode: _unpassed, ...withoutOpenCode } = ALL_ON;
    expect(isHostVisibleByFeatureFlags("opencode", withoutOpenCode)).toBe(false);
  });

  it("gates Claude web and ChatGPT web behind one flag, hidden where it isn't passed", () => {
    const { webClients: _unpassed, ...withoutWebClients } = ALL_ON;
    for (const hostId of ["web-claude", "web-chatgpt"]) {
      expect(FLAG_GATED_HOST_IDS.has(hostId)).toBe(true);
      expect(isHostVisibleByFeatureFlags(hostId, withoutWebClients)).toBe(false);
      expect(
        isHostVisibleByFeatureFlags(hostId, { ...ALL_ON, webClients: false }),
      ).toBe(false);
      expect(
        isHostVisibleByFeatureFlags(hostId, { ...ALL_OFF, webClients: true }),
      ).toBe(true);
      expect(
        hostFeatureFlagState(hostId, { ...ALL_ON, webClients: undefined }),
      ).toBeUndefined();
    }
    // The Claude Code and Codex clients keep their own flags.
    expect(
      isHostVisibleByFeatureFlags("claude-code", { ...ALL_OFF, webClients: true }),
    ).toBe(false);
  });

  it("gates Codex CLI behind the Codex flag, since it runs on the Codex harness", () => {
    expect(
      isHostVisibleByFeatureFlags("codex-cli", { ...ALL_ON, codex: false }),
    ).toBe(false);
    expect(
      isHostVisibleByFeatureFlags("codex-cli", { ...ALL_OFF, codex: true }),
    ).toBe(true);
  });

  it("leaves an ungated host visible no matter what the flags say", () => {
    for (const hostId of ["cursor", "vscode", "windsurf", "anything-else"]) {
      expect(isHostVisibleByFeatureFlags(hostId, ALL_OFF), hostId).toBe(true);
      expect(
        hostFeatureFlagState(hostId, {
          claudeCode: undefined,
          codex: undefined,
          cursorCli: undefined,
        }),
        hostId,
      ).toBe(true);
    }
  });
});

describe("cursor-cli visibility", () => {
  it("is hidden when the flag is off", () => {
    expect(isHostVisibleByFeatureFlags("cursor-cli", ALL_OFF)).toBe(false);
    expect(
      isHostVisibleByFeatureFlags("cursor-cli", {
        ...ALL_ON,
        cursorCli: false,
      }),
    ).toBe(false);
  });

  it("is shown only when its OWN flag is on", () => {
    // Not "any harness flag": a user in the Claude Code audience is not
    // thereby in the Cursor audience.
    expect(
      isHostVisibleByFeatureFlags("cursor-cli", {
        ...ALL_OFF,
        cursorCli: true,
      }),
    ).toBe(true);
    expect(
      isHostVisibleByFeatureFlags("cursor-cli", {
        claudeCode: true,
        codex: true,
        cursorCli: false,
      }),
    ).toBe(false);
  });

  it("reads UNRESOLVED as unresolved, never as visible", () => {
    // The tri-state exists so a deep link can wait rather than guess. The
    // boolean gate must treat "still loading" as not-yet-visible: guessing
    // `true` for the few hundred milliseconds before PostHog answers would show
    // the host to everyone.
    const loading = {
      claudeCode: undefined,
      codex: undefined,
      cursorCli: undefined,
    };
    expect(hostFeatureFlagState("cursor-cli", loading)).toBeUndefined();
    expect(
      isHostVisibleByFeatureFlags(
        "cursor-cli",
        loading as HostFeatureVisibility,
      ),
    ).toBe(false);
  });
});

describe("every surface reads the same map", () => {
  // The regression the module was extracted for: the exclusion set used to be
  // hand-typed per host in one view, so a newly gated host was gated on five
  // surfaces and offered on the sixth.
  const hosts = [
    { id: "cursor-cli" },
    { id: "cursor" },
    { id: "claude-code" },
    { id: "codex" },
  ];

  it("hides Claude Code and Codex from gated pickers when flags are off", () => {
    expect(
      filterHostsByFeatureFlags(hosts, ALL_OFF).map((host) => host.id)
    ).toEqual(["cursor"]);
  });

  it("hides cursor-cli from the host picker, the reports, and the profiles alike", () => {
    const visibility = { ...ALL_ON, cursorCli: false };
    expect(
      filterHostsByFeatureFlags(hosts, visibility).map((h) => h.id),
    ).toEqual(["cursor", "claude-code", "codex"]);
    expect(
      filterProfilesByFeatureFlags(hosts, visibility).map((h) => h.id),
    ).toEqual(["cursor", "claude-code", "codex"]);
    expect(
      filterReportsByFeatureFlags(
        hosts.map((h) => ({ hostId: h.id })),
        visibility,
      ).map((r) => r.hostId),
    ).toEqual(["cursor", "claude-code", "codex"]);
  });

  it("derives the exclusion set from the same map, for every combination", () => {
    expect(excludedFlagGatedHostIds(ALL_ON)).toEqual(APP_TEMPLATE_IDS);
    expect(excludedFlagGatedHostIds(ALL_OFF)).toEqual(
      new Set(FLAG_GATED_HOST_IDS),
    );
    expect(excludedFlagGatedHostIds({ ...ALL_ON, cursorCli: false })).toEqual(
      new Set(["cursor-cli", ...APP_TEMPLATE_IDS]),
    );
  });

  it("keeps the exclusion set and the filters agreeing", () => {
    // Two ways of asking the same question, on six surfaces between them. If
    // they ever disagree, one surface shows what another hides.
    for (const visibility of [
      ALL_ON,
      ALL_OFF,
      { ...ALL_ON, cursorCli: false },
      { ...ALL_OFF, cursorCli: true },
      { ...ALL_OFF, webClients: true },
    ]) {
      const excluded = excludedFlagGatedHostIds(visibility);
      const shown = new Set(
        filterHostsByFeatureFlags([...hosts, { id: "copilot-cli" }, { id: "codex-cli" }, { id: "opencode" }, { id: "web-claude" }, { id: "web-chatgpt" }], visibility).map((h) => h.id),
      );
      for (const id of FLAG_GATED_HOST_IDS) {
        expect(excluded.has(id), `${id} in ${JSON.stringify(visibility)}`).toBe(
          !shown.has(id),
        );
      }
    }
  });
});
