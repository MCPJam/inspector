import { describe, expect, it } from "vitest";
import { buildProjectShareUrl } from "../project-share-link";

const hosted = {
  projectId: "projectsource1234",
  path: "/home",
  origin: "https://preview.mcpjam.com",
  hosted: true,
  electron: false,
  signedIn: true,
};

describe("buildProjectShareUrl", () => {
  it("keeps the hosted origin and prefixes the source project", () => {
    expect(buildProjectShareUrl(hosted)).toBe(
      "https://preview.mcpjam.com/p/projectsource1234/home",
    );
    const path = "/p/projectsource1234/swarms/wave?tab=sessions&session=session";
    expect(buildProjectShareUrl({ ...hosted, path })).toBe(
      hosted.origin + path,
    );
  });

  it("preserves the selected Eval iteration, target and tab", () => {
    const path =
      "/evaluate/suite/suite/runs/run/cases/case/iterations/iteration?target=sibling%7Ehost&tab=trace";
    expect(buildProjectShareUrl({ ...hosted, path })).toBe(
      hosted.origin + "/p/projectsource1234" + path,
    );
  });

  it("uses the hosted app for signed-in desktop", () => {
    expect(
      buildProjectShareUrl({
        ...hosted,
        origin: "http://127.0.0.1:6274",
        hosted: false,
        electron: true,
      }),
    ).toBe("https://app.mcpjam.com/p/projectsource1234/home");
  });

  it("rejects local projects, local web, signed-out desktop, and external paths", () => {
    for (const overrides of [
      { projectId: "local" },
      { projectId: null },
      { hosted: false },
      { electron: true, signedIn: false },
      { path: "//example.test/home" },
      { path: "https://example.test/home" },
    ]) {
      expect(buildProjectShareUrl({ ...hosted, ...overrides })).toBeNull();
    }
  });
});
