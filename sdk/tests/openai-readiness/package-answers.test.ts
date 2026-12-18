import { openAIPackageSubmissionAnswers } from "../../src/openai-readiness/package/submission-answers.js";
import { describe, expect, it } from "vitest";
import { gradeOpenAIReadiness } from "../../src/openai-readiness/runner.js";
import { readOpenAIPluginPackage } from "../../src/openai-readiness/package/reader.js";
import {
  InMemoryOpenAIPackageSource,
  manifestJson,
  squarePng,
} from "./package-fixtures.js";

const stamp = "2026-11-17T00:00:00Z";
async function grade(
  raw: Record<string, unknown> | string,
  hasPublishedVersion = false,
  root?: Record<string, unknown>,
  auth?: Record<string, unknown>,
  headers?: Record<string, string>,
) {
  const source = new InMemoryOpenAIPackageSource({
    "logo.png": squarePng(128),
    "icon.png": squarePng(128),
    ".codex-plugin/plugin.json": typeof raw === "string" ? raw : manifestJson(raw),
    ...(root ? { "plugin.json": JSON.stringify(root) } : {}),
    ".mcp.json": JSON.stringify({
      mcpServers: { sample: { url: "https://example.com/mcp", headers, extensions: { "com.openai": { auth } } } },
    }),
  });
  return gradeOpenAIReadiness({
    target: "https://example.com/mcp",
    mode: "mcp-uploaded-skills",
    authMode: "headless",
    capabilities: [],
    startedAt: stamp,
    evaluatedAt: stamp,
    durationMs: 0,
    submissionAnswers: [],
    hasPublishedVersion,
    package: await readOpenAIPluginPackage(source),
  });
}
const presentation = {
  developerName: "Example",
  displayName: "Sample",
  shortDescription: "Find sample notes",
  longDescription: "Search a sample workspace.",
  category: "Developer Tools",
  websiteURL: "https://example.com",
  privacyPolicyURL: "https://example.com/privacy",
  supportURL: "https://example.com/help",
  termsOfServiceURL: "https://example.com/terms",
};
const agentPluginsRoot = {
  $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  name: "sample",
};

describe("package evidence in a saved ChatGPT rehearsal", () => {
  const listing = { ...presentation, capabilities: [], logo: "./logo.png", composerIcon: "./icon.png" };
  it("keeps private import compatibility separate from public MCP layout", async () => {
    const direct = { notes: { url: "https://example.org/mcp", extensions: { "com.openai": { auth: { type: "none" } } } } };
    const packageEvidence = await readOpenAIPluginPackage(new InMemoryOpenAIPackageSource({
      ".codex-plugin/plugin.json": manifestJson({ interface: listing, mcpServers: "./.mcp.json" }),
      ".mcp.json": JSON.stringify(direct),
      "logo.png": squarePng(128),
      "icon.png": squarePng(128),
    }));
    expect(packageEvidence.manifest?.mcpServerNames).toEqual(["notes"]);
    const result = gradeOpenAIReadiness({
      target: "https://example.org/mcp", mode: "mcp-uploaded-skills", authMode: "headless",
      capabilities: [], startedAt: stamp, evaluatedAt: stamp, durationMs: 0, package: packageEvidence,
    });
    expect(result.findings.find(f => f.id === "openai.package.public-submission")?.remediation)
      .toContain("top-level mcpServers");
  });
  it.each(["logo", "composerIcon"])("requires the referenced %s file", async (field) => {
    const result = await grade({ interface: { ...listing, [field]: "./missing.png" } }, false, undefined, { type: "none" });
    const check = result.findings.find(f => f.id === "openai.package.public-submission");
    expect(check?.status).toBe("violated");
    expect(check?.remediation).toContain(field);
  });
  const oauth = { type: "oauth", authorizationUrl: "https://example.org/auth", tokenUrl: "https://example.org/token" };
  it.each([
    [undefined, "violated"],
    [{ type: "api_key" }, "violated"],
    [{ type: "oauth" }, "violated"],
    [{ ...oauth, client: { mode: "provided" } }, "violated"],
    [{ ...oauth, client: { mode: "dcr" } }, "violated"],
    [{ ...oauth, client: { mode: "cimd", clientId: "extra" } }, "violated"],
    [{ ...oauth, client: { mode: "cimd" } }, "satisfied"],
    [{ ...oauth, type: "mixed", client: { mode: "provided", clientId: "app" } }, "satisfied"],
    [{ ...oauth, client: { mode: "dcr" }, registrationUrl: "https://example.org/register" }, "satisfied"],
    [{ type: "none" }, "satisfied"],
  ] as const)("checks public authentication %j", async (auth, status) => {
    const result = await grade({ interface: listing, mcpServers: "./.mcp.json" }, false, undefined, auth);
    expect(result.findings.find(f => f.id === "openai.package.public-submission")?.status).toBe(status);
  });

  it("does not accept missing category, Codex fields or an unassigned country", async () => {
    const result = await grade({
      interface: { ...presentation, category: undefined },
      extensions: { "com.openai": { publication: { countries: ["ZZ"] } } },
    }, false, undefined, { type: "none" });
    for (const id of ["openai.submission.listing-fields", "openai.submission.geography"]) {
      expect(result.findings.find(f => f.id === id)?.status).toBe("violated");
    }
    const problems = result.findings.find(f => f.id === "openai.package.public-submission")?.remediation;
    for (const field of ["category", "logo", "composerIcon", "capabilities"]) expect(problems).toContain(field);
  });

  it("rejects nonempty headers without copying their values into results", async () => {
    const result = await grade({ interface: listing }, false, undefined, { type: "none" }, { "X-Example": "private-marker" });
    const check = result.findings.find(f => f.id === "openai.package.public-submission");
    expect(check?.status).toBe("violated");
    expect(check?.remediation).toContain("headers");
    expect(JSON.stringify(result.findings)).not.toContain("private-marker");
  });

  it("checks video without requiring credentials for an anonymous server", async () => {
    const raw = { interface: listing, extensions: { "com.openai": { review: { demo_recording_url: "https://example.com/demo" } } } };
    for (const [type, status] of [["none", "satisfied"], ["oauth", "violated"]]) {
      const result = await grade(raw, false, undefined, { type });
      expect(result.findings.find(f => f.id === "openai.submission.demo-access")?.status).toBe(status);
    }
  });
  it("grades package listing and policy copy without importing credentials or inventing review materials", async () => {
    const result = await grade({
      interface: presentation,
      extensions: {
        "com.openai": {
          review: { test_credentials: { password: "DO_NOT_IMPORT" } },
        },
      },
    });
    for (const id of [
      "openai.submission.listing-fields",
      "openai.submission.urls",
      "openai.policy.non-promotional-listing",
    ]) {
      expect(result.findings.find((f) => f.id === id)).toMatchObject({
        status: "satisfied",
        details: { packageDerived: true },
      });
    }
    expect(
      result.findings.find((f) => f.id === "openai.submission.test-cases")
        ?.status
    ).toBe("violated");
    expect(
      result.findings.find((f) => f.id === "openai.submission.release-notes")
        ?.status
    ).toBe("not-applicable");
    expect(JSON.stringify(result.findings)).not.toContain("DO_NOT_IMPORT");
    expect(JSON.stringify(result.findings)).not.toMatch(
      /submissionProfile|no submission profile/
    );
  });
  it("grades an update's release notes and explicit country targeting", async () => {
    const result = await grade(
      {
        interface: presentation,
        extensions: {
          "com.openai": {
            publication: { release_notes: "Improved search", countries: [] },
          },
        },
      },
      true
    );
    for (const id of [
      "openai.submission.release-notes",
      "openai.submission.geography",
    ]) {
      expect(result.findings.find((f) => f.id === id)).toMatchObject({
        status: "satisfied",
        details: { packageDerived: true },
      });
    }
    const missing = await grade({ interface: presentation }, true);
    expect(
      missing.findings.find((f) => f.id === "openai.submission.release-notes")
        ?.status
    ).toBe("violated");
  });
  it("uses the OpenAI extension's listing over the legacy interface", async () => {
    const result = await grade({
      interface: presentation,
      extensions: {
        "com.openai": {
          interface: { ...presentation, supportURL: "http://example.com" },
        },
      },
    });
    expect(
      result.findings.find((f) => f.id === "openai.submission.urls")?.status
    ).toBe("violated");
  });
  it("reports website and terms links missing from a package it read", async () => {
    const result = await grade({
      interface: {
        ...presentation,
        websiteURL: undefined,
        termsOfServiceURL: undefined,
      },
    });
    expect(result.findings.find((f) => f.id === "openai.submission.urls")).toMatchObject({
      status: "violated",
      details: {
        issues: [
          expect.objectContaining({ key: "listing.website" }),
          expect.objectContaining({ key: "listing.terms" }),
        ],
      },
    });
  });
  it("reads the Codex overlay when the root has no OpenAI extension", async () => {
    const result = await grade({ interface: presentation }, false, agentPluginsRoot);
    expect(result.findings.find((f) => f.id === "openai.submission.urls")).toMatchObject({
      status: "satisfied",
    });
  });
  it("uses the root listing when the Codex overlay has no listing", async () => {
    const result = await grade({ extensions: { "com.openai": { review: {} } } }, false, {
      ...agentPluginsRoot,
      interface: presentation,
    });
    expect(result.findings.find((f) => f.id === "openai.submission.urls")?.status).toBe("satisfied");
  });
  it("does not report a gap for malformed Codex JSON when the root declares OpenAI metadata", async () => {
    const result = await grade("{invalid", false, {
      ...agentPluginsRoot,
      extensions: { "com.openai": { interface: presentation } },
    });
    expect(result.findings.find((f) => f.id === "openai.submission.urls")?.status).toBe("satisfied");
    expect(result.findings.map(({ id }) => id)).not.toContain(
      "openai.package.observation..codex-plugin/plugin.json"
    );
  });
  it("rejects HTTPS links that the URL parser repairs", async () => {
    const result = await grade({
      interface: { ...presentation, websiteURL: "https:/example.com" },
    });
    expect(result.findings.find((f) => f.id === "openai.submission.urls")).toMatchObject({
      status: "violated",
      details: { issues: [expect.objectContaining({ key: "listing.website", code: "format" })] },
    });
  });
  it("does not confuse a publisher name with verified publishing permission", async () => {
    const result = await grade({ interface: presentation });
    expect(
      result.findings.find((f) => f.id === "openai.submission.account")
    ).toMatchObject({
      status: "not-evaluated",
      notEvaluatedReason: expect.stringContaining("OpenAI's dashboard"),
    });
  });
});

it("preserves saved review scalars on omission, but honors an explicit clear", async () => {
  const saved = [
    {
      key: "reviewer.releaseNotes",
      value: "Saved release notes",
      origin: "imported" as const,
    },
  ];
  const read = (publication: Record<string, unknown>) =>
    readOpenAIPluginPackage(
      new InMemoryOpenAIPackageSource({
        ".codex-plugin/plugin.json": manifestJson({
          extensions: { "com.openai": { publication } },
        }),
      })
    );
  expect(
    openAIPackageSubmissionAnswers(await read({}), saved).find(
      (a) => a.key === "reviewer.releaseNotes"
    )?.value
  ).toBe("Saved release notes");
  expect(
    openAIPackageSubmissionAnswers(
      await read({ release_notes: "" }),
      saved
    ).find((a) => a.key === "reviewer.releaseNotes")?.value
  ).toBe("");
});

it("preserves omitted test cases and clears both lists for an explicit empty declaration", async () => {
  const saved = [
    {
      key: "reviewer.testCases",
      value: [{ prompt: "Saved case" }],
      origin: "imported" as const,
    },
  ];
  const read = (review: Record<string, unknown>) =>
    readOpenAIPluginPackage(
      new InMemoryOpenAIPackageSource({
        ".codex-plugin/plugin.json": manifestJson({
          extensions: { "com.openai": { review } },
        }),
        ".mcp.json": JSON.stringify({
          mcpServers: { sample: { url: "https://example.com/mcp" } },
        }),
      })
    );
  expect(
    openAIPackageSubmissionAnswers(await read({}), saved).find(
      (a) => a.key === "reviewer.testCases"
    )?.value
  ).toEqual(saved[0].value);
  expect(
    openAIPackageSubmissionAnswers(await read({ test_cases: {} }), saved).find(
      (a) => a.key === "reviewer.testCases"
    )?.value
  ).toEqual([]);
});
