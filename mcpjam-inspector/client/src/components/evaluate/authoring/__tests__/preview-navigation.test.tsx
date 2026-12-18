import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import {
  PreviewNavigation,
  previewEditorSearch,
  previewPanelSearch,
} from "../preview-navigation";

const projectId = "jd7a7tm9rh2f1k2t0tqeywtd8h7y06qx";

vi.mock("@/components/ui/sidebar", async (original) => ({
  ...(await original<object>()),
  useSidebar: () => ({ isMobile: false }),
}));
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: () => ({ data: [{ id: "suite", name: "Travel" }] }),
}));

describe("Preview navigation", () => {
  it.each([
    ["?tab=coverage&benchmark=suite", "Coverage"],
    ["/personas?benchmark=suite", "Personas"],
    ["?benchmark=suite&tab=runs", "Travel"],
    ["", "Benchmarks"],
  ])(
    "keeps only the current project or Benchmark active: %s",
    (entry, active) => {
      const base = `/p/${projectId}/evaluate/preview`;
      render(
        <MemoryRouter initialEntries={[base + entry]}>
          <PreviewNavigation projectId={projectId} />
        </MemoryRouter>,
      );
      for (const [name, suffix] of [
        ["Benchmarks", ""],
        ["Personas", "/personas"],
        ["Coverage", "?tab=coverage"],
        ["Travel", "?benchmark=suite"],
      ]) {
        expect(screen.getByRole("link", { name })).toHaveAttribute(
          "href",
          base + suffix,
        );
      }
      expect(
        screen.getByRole("link", { current: "page" }),
      ).toHaveAccessibleName(active);
      expect(screen.queryByText("Experiments")).toBeNull();
    },
  );

  it("keeps Benchmark and Coverage origin through edit, save and Back", () => {
    const original = new URLSearchParams(
      "tab=coverage&persona=p1&by=goal&gaps=1&benchmark=b1",
    );
    const editing = previewEditorSearch(original, "g1", "r1");
    expect(editing.get("goal")).toBe("g1");
    expect(previewEditorSearch(editing, "g1", "r2").get("revision")).toBe("r2");
    expect(previewPanelSearch(editing).toString()).toBe(original.toString());
    expect(previewEditorSearch(editing, "g1").has("revision")).toBe(false);
    expect(original.has("goal")).toBe(false);
  });

});
