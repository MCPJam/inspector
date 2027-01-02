import { describe, expect, it } from "vitest";
import {
  resolveHostLogo,
  resolveHostLogoByName,
  resolveHostStyleByName,
  UNKNOWN_HOST_LOGO,
} from "@/lib/host-logo";
import { BUILT_IN_HOST_STYLES } from "@/lib/client-styles/built-ins";
import { getScenarioHostLogo } from "@/lib/scenario-client-style";

const DEFAULT_STYLE = "mcpjam";
const UNREGISTERED = [undefined, null, "retired-style"];
const THEMES = ["light", "dark"] as const;
const RECOGNISED = [
  ...BUILT_IN_HOST_STYLES.map((style) => style.chatUi.label),
  "Grok Build",
  "Cursor (Grok Build)",
  "Codex QA",
].filter((name) => resolveHostStyleByName(name) !== null);
const UNRECOGNISED = ["Team bot", "Acme Internal Bot", ""];

describe("which of a client's style and name picks its logo", () => {
  it("has names of both kinds to check", () => {
    expect(RECOGNISED.length).toBeGreaterThan(20);
    expect(UNRECOGNISED.map(resolveHostStyleByName)).toEqual(
      UNRECOGNISED.map(() => null),
    );
  });

  it.each(
    BUILT_IN_HOST_STYLES.map((style) => style.id).filter(
      (id) => id !== DEFAULT_STYLE,
    ),
  )("the %s style wins over every name", (hostStyle) => {
    for (const theme of THEMES) {
      for (const name of [...RECOGNISED, ...UNRECOGNISED]) {
        expect(resolveHostLogo({ name, hostStyle }, theme), name).toBe(
          getScenarioHostLogo(hostStyle, undefined, theme),
        );
      }
    }
  });

  it.each([DEFAULT_STYLE, ...UNREGISTERED])(
    "a recognised name wins over the style %s",
    (hostStyle) => {
      for (const theme of THEMES) {
        for (const name of RECOGNISED) {
          expect(resolveHostLogo({ name, hostStyle }, theme), name).toBe(
            resolveHostLogoByName(name, theme),
          );
        }
      }
    },
  );

  it("an unrecognised name keeps MCPJam's logo only on the default style", () => {
    const mcpjamLogo = getScenarioHostLogo(DEFAULT_STYLE);
    expect(mcpjamLogo).not.toBe(UNKNOWN_HOST_LOGO);
    for (const name of UNRECOGNISED) {
      expect(resolveHostLogo({ name, hostStyle: DEFAULT_STYLE })).toBe(
        mcpjamLogo,
      );
      for (const hostStyle of UNREGISTERED) {
        expect(resolveHostLogo({ name, hostStyle })).toBe(UNKNOWN_HOST_LOGO);
      }
    }
  });
});

// Grok Build is Cursor renamed. Grokbot is a different product whose connector
// sends Cursor's handshake.
it.each([
  ["Cursor (Grok Build)", "cursor"],
  ["Grok Build, was Cursor", "cursor"],
  ["Cursor CLI (Grok Build)", "cursor-cli"],
  ["Grokbot via Cursor", "grokbot"],
  ["Cursor for Grokbot", "grokbot"],
  ["Grokbot via Grok Build", "grokbot"],
  ["Grok Build for Grokbot", "grokbot"],
])("places %s as %s", (name, hostId) => {
  expect(resolveHostStyleByName(name)).toBe(hostId);
});
