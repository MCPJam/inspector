import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import {
  PreviewNavigation,
  previewEditorSearch,
  previewPanelSearch,
} from "../preview-navigation";

const projectId = "jd7a7tm9rh2f1k2t0tqeywtd8h7y06qx";

describe("Preview navigation", () => {
  it("offers project-scoped links with one accessible current page", () => {
    render(
      <MemoryRouter>
        <PreviewNavigation
          projectId={projectId}
          activeTab="coverage"
          personaCount={2}
          showExperiments
        />
      </MemoryRouter>,
    );
    for (const [label, suffix] of [
      ["Benchmarks", ""],
      ["Personas 2", "/personas"],
      ["Coverage", "?tab=coverage"],
      ["Experiments", "?tab=experiments"],
    ]) {
      expect(screen.getByRole("link", { name: label })).toHaveAttribute(
        "href",
        `/p/${projectId}/evaluate/preview${suffix}`,
      );
    }
    expect(screen.getByRole("link", { current: "page" })).toHaveTextContent(
      "Coverage",
    );
  });

  it.each([undefined, false])(
    "withholds Experiments while the gate or panel is unavailable: %s",
    (showExperiments) => {
      render(
        <MemoryRouter>
          <PreviewNavigation
            projectId={projectId}
            activeTab="benchmarks"
            showExperiments={showExperiments}
          />
        </MemoryRouter>,
      );
      expect(
        screen.queryByRole("link", { name: "Experiments" }),
      ).not.toBeInTheDocument();
      expect(screen.getAllByRole("link")).toHaveLength(3);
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

  it("carries only the selected Benchmark across authoring tabs", () => {
    render(
      <MemoryRouter
        initialEntries={[
          "/evaluate/preview?goal=g1&revision=r1&case=c1&persona=p1",
        ]}
      >
        <PreviewNavigation
          projectId={projectId}
          activeTab="benchmarks"
          benchmarkId="benchmark 1"
          showExperiments
        />
      </MemoryRouter>,
    );
    for (const [label, query] of [
      ["Benchmarks", "benchmark=benchmark+1"],
      ["Personas", "benchmark=benchmark+1"],
      ["Coverage", "tab=coverage&benchmark=benchmark+1"],
      ["Experiments", "tab=experiments"],
    ]) {
      const href = screen
        .getByRole("link", { name: label })
        .getAttribute("href")!;
      expect(href.split("?")[1]).toBe(query);
    }
  });
});
