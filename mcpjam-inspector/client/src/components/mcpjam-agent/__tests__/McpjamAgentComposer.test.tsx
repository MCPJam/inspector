import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { McpjamAgentComposer } from "../McpjamAgentComposer";

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (select: (state: { themeMode: string }) => unknown) =>
    select({ themeMode: "light" }),
}));

describe("McpjamAgentComposer", () => {
  // Muted placeholder text measures 3.65:1 in light mode; foreground/75 clears 4.5:1.
  it("uses the readable placeholder color outside host scenarios", () => {
    render(
      <McpjamAgentComposer value="" onChange={() => {}} onSubmit={() => {}} />,
    );
    expect(screen.getByRole("textbox").className).toContain(
      "placeholder:text-foreground/75",
    );
  });
});
