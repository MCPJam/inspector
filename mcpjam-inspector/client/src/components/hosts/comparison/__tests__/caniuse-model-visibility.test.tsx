import { render, screen } from "@testing-library/react";
import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { describe, expect, it } from "vitest";
import { getCaniuseCapabilityBySlug } from "../caniuse-capability-catalog";
import { createCaniuseQueries } from "../caniuse-mcp-matrix";
import { ModelVisibilityCell, visibilityStatus } from "../caniuse-model-visibility";
import { buildPresetCompareEntries } from "../host-compare-presets";

const catalog = bundledHostCompatCatalog();
const { subjects } = buildPresetCompareEntries(catalog);

describe("public model-visibility evidence", () => {
  it.each(["content", "structured-content", "result-meta", "with-one-field-empty"])(
    "links to the %s row",
    (slug) => {
      const suffix = slug.startsWith("with") ? slug : `for-${slug}`;
      expect(getCaniuseCapabilityBySlug(`model-visibility-${suffix}`)?.field).toMatchObject({
        subsection: "Model visibility",
        section: "agent",
      });
      expect(getCaniuseCapabilityBySlug("structured-content")?.field.section).toBe("apps");
    },
  );

  it("keeps reply evidence and direct versus code captures distinct", () => {
    for (const id of ["chatgpt", "claude", "github-copilot"]) {
      expect(catalog.hostsById[id].modelVisibility?.map((run) => run.evidence)).toEqual(["reply"]);
    }
    expect(catalog.hostsById.copilot.modelVisibility).toBeUndefined();
    expect(catalog.hostsById.codex.modelVisibility?.map((run) => run.path)).toEqual(["direct", "code-full-value"]);
    expect(catalog.piModelVisibility?.map((run) => run.path)).toEqual(["direct", "code-full-value"]);
  });

  it("reports observations without a support verdict in the public MCP lookup", () => {
    const result = createCaniuseQueries(catalog).getSupport({
      capability: "model-visibility-for-content",
      clients: ["codex", "muse"],
    });
    expect(result).toMatchObject({
      capability: { measurement: "model visibility evidence" },
      clients: [
        { id: "codex", status: "observed", observations: [
          { path: "direct", evidence: "captured-input" },
          { path: "code-full-value", evidence: "captured-input" },
        ] },
        { id: "muse", status: "untested", observations: [] },
      ],
    });
  });

  it("shows untested clients and distinguishes missing-signal states", () => {
    render(<ModelVisibilityCell subject={subjects["preset:muse"]} part="structuredContent" />);
    expect(screen.getByText("Untested")).toBeTruthy();
    const cursor = catalog.hostsById.cursor.modelVisibility?.[0];
    const codex = catalog.hostsById.codex.modelVisibility?.[0];
    const claude = catalog.hostsById.claude.modelVisibility?.[0];
    if (!cursor || !codex || !claude) throw new Error("missing bundled evidence");
    expect(visibilityStatus(cursor, 1, "emptyField")).toBe("No echo");
    expect(visibilityStatus(codex, 0, "content")).toBe("Absent in capture");
    expect(visibilityStatus(codex, 1, "content")).toBe("Not sent");
    expect(visibilityStatus(claude, 4, "content")).toBe("Ungraded");
    expect(visibilityStatus({ ...cursor, cases: ["truncated"] }, 0, "content")).toBe("Truncated");
  });
});
