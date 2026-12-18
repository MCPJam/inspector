import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePreviewNavigation } from "@/hooks/useEvalsPreview";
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
const gate = vi.hoisted(() => ({
  enabled: true as boolean | undefined,
  catalog: vi.fn(),
}));
vi.mock("@/hooks/use-is-member-actor", () => ({
  useIsMemberActor: () => true,
}));
vi.mock("@/hooks/useProjects", () => ({ shouldQueryProjectId: () => true }));
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (name: string) => {
    if (name === "featureAvailability:getProjectEvalsPreview")
      return { data: gate.enabled };
    gate.catalog(name);
    return { data: [{ id: "suite", name: "Travel" }] };
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  gate.enabled = true;
  gate.catalog.mockClear();
});

describe("Preview navigation", () => {
  it.each([
    [true, true, false],
    [true, false, true],
    [false, false, false],
    [undefined, false, false],
  ])(
    "separates Preview %s from billing denied %s and pending %s",
    (enabled, denied, pending) => {
      vi.stubEnv("VITE_MCPJAM_PRIVATE_EVAL_AUTHORING", "true");
      gate.enabled = enabled;
      function Sidebar() {
        const access = usePreviewNavigation(projectId, denied, pending);
        return <PreviewNavigation projectId={projectId} access={access} />;
      }
      render(
        <MemoryRouter>
          <Sidebar />
        </MemoryRouter>,
      );
      for (const name of ["Benchmarks", "Personas", "Coverage", "Travel"]) {
        expect(!!screen.queryByRole("link", { name })).toBe(enabled === true);
      }
      expect(gate.catalog).toHaveBeenCalledTimes(enabled ? 1 : 0);
    },
  );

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
          <PreviewNavigation
            projectId={projectId}
            access={{ preview: true, experiments: true }}
          />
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
