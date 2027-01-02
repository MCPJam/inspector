import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import {
  comparePublishingDrafts,
  editPublishingDraft,
  generatePublishingDraft,
  publishingPackGaps,
} from "../../src/directory-readiness/publishing-pack/index.js";
import type { PublishingPackSource } from "../../src/directory-readiness/publishing-pack/types.js";
import { inspectPublishingPlugin } from "../../src/directory-readiness/publishing-pack/manifest.js";
import { buildPublishingArtifacts } from "../../src/directory-readiness/publishing-pack/artifacts.js";
import {
  writeArchive,
  textBytes,
} from "../../src/directory-readiness/publishing-pack/archive.js";
import {
  samplePackageFiles,
  SAMPLE_SERVER_URL,
  SAMPLE_ICON_SVG,
} from "../plugin-bundle/chatgpt-package-fixtures.js";

const source: PublishingPackSource = {
  directory: "openai",
  server: {
    name: "Sample Notes",
    url: SAMPLE_SERVER_URL,
    authentication: "oauth",
    revision: "17",
    tools: [
      {
        name: "search_notes",
        description: "Find notes",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true },
      },
      {
        name: "read_note",
        description: "Read a note",
        annotations: { readOnlyHint: true },
      },
    ],
  },
};
const draft = () => generatePublishingDraft(source);
async function toZip(files: Record<string, string>) {
  return writeArchive(
    new Map(
      Object.entries(files).map(([key, text]) => [
        key,
        { bytes: textBytes(text) },
      ])
    )
  );
}

describe("publishing pack artifacts", () => {
  it("builds the two native manifests from an authenticated URL and checks the exact archived bytes", async () => {
    const a = await buildPublishingArtifacts(draft());
    expect(a.pluginZip).toBeDefined();
    const inspected = await inspectPublishingPlugin(a.pluginZip!);
    expect(inspected).toMatchObject({
      name: "sample-notes",
      version: "1.0.0",
      servers: { "sample-notes": SAMPLE_SERVER_URL },
    });
    const uploaded = await JSZip.loadAsync(a.pluginZip!);
    const mcp = JSON.parse(await uploaded.file("mcp.json")!.async("string"));
    expect(
      mcp.mcpServers["sample-notes"].extensions["com.openai"].auth
    ).toEqual({ type: "oauth" });
    const team = await JSZip.loadAsync(a.packZip);
    expect(await team.file("plugin.zip")!.async("uint8array")).toEqual(
      a.pluginZip
    );
    expect(
      JSON.parse(await team.file("publishing-report.json")!.async("string"))
        .status
    ).toBe("draft");
    const cases = JSON.parse(
      await team.file("reviewer-cases.json")!.async("string")
    );
    expect(
      cases.every(
        (c: { result: { status: string } }) => c.result.status === "draft"
      )
    ).toBe(true);
    expect((await buildPublishingArtifacts(draft())).packZip).toEqual(
      a.packZip
    );
  });

  it("preserves source identity, assets, skills, unrelated fields, and the original ZIP for hosted-only revisions", async () => {
    const files = samplePackageFiles();
    const raw = JSON.parse(files["plugin.json"]);
    raw.extensions["example.publisher"] = { feature: "retained" };
    files["plugin.json"] = JSON.stringify(raw);
    const original = await toZip(files);
    const plugin = await inspectPublishingPlugin(original, SAMPLE_SERVER_URL);
    const prior = generatePublishingDraft({ ...source, plugin });
    const unchanged = await buildPublishingArtifacts(prior, {
      sourcePluginZip: original,
    });
    expect(unchanged.pluginZip).toEqual(original);
    const revised = editPublishingDraft(prior, {
      listing: { description: "A revised, publisher-owned description." },
    });
    expect(revised.listing.version).toBe("1.0.1");
    const edited = await buildPublishingArtifacts(revised, {
      sourcePluginZip: original,
    });
    const zip = await JSZip.loadAsync(edited.pluginZip!);
    expect(await zip.file("skills/find-notes/SKILL.md")!.async("string")).toBe(
      files["skills/find-notes/SKILL.md"]
    );
    expect(await zip.file("assets/icon.svg")!.async("string")).toBe(
      files["assets/icon.svg"]
    );
    const manifest = JSON.parse(await zip.file("plugin.json")!.async("string"));
    expect(manifest.extensions["example.publisher"]).toEqual({
      feature: "retained",
    });
    expect(manifest.name).toBe("sample-notes");
    expect(manifest.extensions["com.openai"].review.test_cases).toEqual(
      raw.extensions["com.openai"].review.test_cases
    );
    expect(
      generatePublishingDraft({ ...source, plugin }, revised).listing
    ).toEqual(revised.listing);
  });

  it("withholds a native artifact for missing, wrong, or private source bytes while allowing a draft download", async () => {
    const files = samplePackageFiles();
    const zip = await toZip(files);
    const plugin = await inspectPublishingPlugin(zip);
    const imported = generatePublishingDraft({ ...source, plugin });
    for (const [assets, gap] of [
      [{}, "package.source"],
      [
        {
          sourcePluginZip: await toZip({
            ...files,
            "assets/extra.txt": "fixture",
          }),
        },
        "package.source",
      ],
    ] as const) {
      const a = await buildPublishingArtifacts(imported, assets);
      expect(a.pluginZip).toBeUndefined();
      expect(a.gaps.map((g) => g.id)).toContain(gap);
      expect(
        (await JSZip.loadAsync(a.packZip)).file("publishing-report.json")
      ).toBeTruthy();
    }
    const unsafe = await toZip({
      ...files,
      "settings.json": JSON.stringify({ password: "sensitive marker" }),
    });
    const a = await buildPublishingArtifacts(
      generatePublishingDraft({
        ...source,
        plugin: await inspectPublishingPlugin(unsafe),
      }),
      { sourcePluginZip: unsafe }
    );
    expect(a.gaps.map((g) => g.id)).toContain("package.private-content");
    expect(a.pluginZip).toBeUndefined();
  });

  it("exports the Claude connector with permissions, reviewer instructions and only explicitly approved binary assets", async () => {
    const d = generatePublishingDraft({
      ...source,
      directory: "claude",
      evidence: {
        checks: [],
        media: [
          {
            id: "yes",
            filename: "demo.mp4",
            kind: "recording",
            approved: true,
          },
          {
            id: "no",
            filename: "secret.png",
            kind: "screenshot",
            approved: false,
          },
        ],
      },
    });
    const a = await buildPublishingArtifacts(d, {
      media: [
        { id: "yes", bytes: textBytes("demo fixture") },
        { id: "no", bytes: textBytes("private fixture") },
      ],
    });
    const zip = await JSZip.loadAsync(a.packZip);
    expect(Object.keys(zip.files)).toContain("media/recording-1.mp4");
    expect(Object.keys(zip.files)).not.toContain("media/screenshot-2.png");
    expect(a.pluginZip).toBeUndefined();
    expect(
      JSON.parse(await zip.file("claude-connector.json")!.async("string"))
        .tools[0].annotations.readOnlyHint
    ).toBe(true);
  });

  it("exports Claude form answers in portal order, with the saved draft edits and without internal reviewer inputs", async () => {
    const d = generatePublishingDraft(
      { ...source, directory: "claude" },
      undefined,
      [
        { key: "dataHandling.sponsored", value: "no", origin: "confirmed" },
        { key: "listing.support", value: "old@example.org", origin: "set" },
        {
          key: "useCases.pairs",
          value: [
            { useCase: "Find notes", examplePrompt: "Find my meeting notes" },
          ],
          origin: "set",
        },
        {
          key: "testLaunch.identityArgs",
          value: "private-fixture-marker",
          origin: "set",
        },
      ]
    );
    const edited = editPublishingDraft(d, {
      listing: { supportUrl: "review@example.org" },
    });
    const artifact = await buildPublishingArtifacts(edited);
    const zip = await JSZip.loadAsync(artifact.packZip);
    const text = await zip.file("claude-connector.json")!.async("string");
    const { submissionForm } = JSON.parse(text);
    expect(submissionForm.map((s: { step: string }) => s.step)).toEqual([
      "connection",
      "listing",
      "useCases",
      "company",
      "authentication",
      "dataHandling",
      "testLaunch",
      "compliance",
    ]);
    expect(submissionForm[1].answers).toContainEqual(
      expect.objectContaining({
        key: "listing.support",
        value: "review@example.org",
      })
    );
    expect(submissionForm[2].answers).toContainEqual(
      expect.objectContaining({
        key: "useCases.pairs",
        value: [
          { useCase: "Find notes", examplePrompt: "Find my meeting notes" },
        ],
      })
    );
    expect(submissionForm[5].answers).toContainEqual(
      expect.objectContaining({
        key: "dataHandling.sponsored",
        value: "no",
        origin: "confirmed",
      })
    );
    expect(text).not.toContain("private-fixture-marker");
    expect(JSON.stringify(edited)).not.toContain("private-fixture-marker");
    expect(artifact.gaps.map((g) => g.id)).not.toContain("listing.supportUrl");
    expect(
      publishingPackGaps(
        editPublishingDraft(draft(), {
          listing: { supportUrl: "review@example.org" },
        })
      ).map((g) => g.id)
    ).toContain("listing.supportUrl");
    const refreshed = generatePublishingDraft(
      { ...source, directory: "claude" },
      edited,
      []
    );
    expect(comparePublishingDrafts(edited, refreshed).listingFields).toContain(
      "dataHandling.sponsored"
    );
  });

  it("derives proof reuse from changed inputs, with org proof explicitly labelled and demo playback bound to the URL", () => {
    const observed = generatePublishingDraft({
      ...source,
      evidence: {
        checks: [],
        media: [
          {
            id: "m1",
            filename: "run.webm",
            kind: "recording",
            approved: true,
            runId: "run-1",
          },
        ],
        reviewer: {
          runId: "run-1",
          status: "passed",
          scope: "organization",
          observation: "Review org marker returned.",
          toolName: "read_note",
        },
        caseResults: [
          {
            caseId: "positive:read_note",
            status: "passed",
            runId: "run-1",
            observation: "fixture",
          },
        ],
      },
    });
    const iconEdit = editPublishingDraft(observed, {
      listing: { iconPath: "assets/logo.svg" },
    });
    expect(comparePublishingDrafts(observed, iconEdit)).toMatchObject({
      rerunReviewer: false,
      rerunCases: [],
      packageChanged: true,
    });
    expect(publishingPackGaps(iconEdit).map((g) => g.id)).not.toContain(
      "reviewer.access"
    );
    const changed = generatePublishingDraft(
      {
        ...source,
        server: {
          ...source.server,
          tools: source.server.tools.map((t) =>
            t.name === "read_note"
              ? { ...t, inputSchema: { type: "object" } }
              : t
          ),
        },
      },
      observed
    );
    expect(comparePublishingDrafts(observed, changed)).toMatchObject({
      rerunReviewer: true,
      rerunCases: ["positive:read_note"],
      packageChanged: false,
    });
    expect(changed.evidence.reviewer).toBeUndefined();
    expect(changed.evidence.caseResults).toEqual([]);
    expect(changed.evidence.media).toEqual([]);
    expect(
      comparePublishingDrafts(observed, changed).toolFields?.[0]?.paths.some(
        (path) => path.startsWith("inputSchema")
      )
    ).toBe(true);
    const refreshed = generatePublishingDraft(
      { ...source, server: changed.server, evidence: observed.evidence },
      changed
    );
    expect(refreshed.evidence.reviewer).toBeUndefined();
    expect(refreshed.evidence.caseResults).toEqual([]);
    expect(publishingPackGaps(changed).map((g) => g.id)).toContain(
      "reviewer.access"
    );
    expect(() =>
      generatePublishingDraft({
        ...source,
        server: {
          ...source.server,
          url: "https://owner:secret@example.org/mcp",
        },
      })
    ).toThrow();
  });

  it("recovers an initially empty catalog and a previously stale discovery after authorization", () => {
    const check = {
      id: "server.discovery",
      title: "Tools",
      status: "unverified" as const,
      observation: "Unable to list",
      nextAction: "Reconnect",
    };
    const first = generatePublishingDraft({
      ...source,
      server: { ...source.server, tools: [] },
      evidence: { checks: [check], media: [] },
    });
    expect(first.cases).toEqual([]);
    const legacy = { ...first, staleRuns: { "check:server.discovery": "" } };
    const current = {
      ...source,
      evidence: {
        media: [],
        checks: [
          {
            ...check,
            status: "passed" as const,
            observation: "Listed two tools",
          },
        ],
      },
    };
    const recovered = generatePublishingDraft(current, legacy);
    expect(recovered.cases.map((c) => c.id)).toEqual([
      "positive:search_notes",
      "positive:read_note",
      "negative:unrelated",
    ]);
    expect(recovered.listing.description).toContain("search_notes");
    expect(recovered.evidence.checks).toEqual(current.evidence.checks);
    expect(recovered.staleRuns).toBeUndefined();

    const customized = editPublishingDraft(recovered, {
      cases: [],
      listing: { description: "" },
    });
    expect(generatePublishingDraft(current, customized)).toMatchObject({
      cases: [],
      listing: { description: "" },
    });
  });

  it("reads a publisher's uploaded SVG at its declared path", async () => {
    const d = editPublishingDraft(draft(), {
      listing: { iconPath: "./assets/logo.svg" },
    });
    const a = await buildPublishingArtifacts(d, {
      icon: { path: "assets/logo.svg", bytes: textBytes(SAMPLE_ICON_SVG) },
    });
    expect(a.pluginZip).toBeDefined();
    expect(
      (await JSZip.loadAsync(a.pluginZip!)).file("assets/logo.svg")
    ).toBeTruthy();
    const updated = await buildPublishingArtifacts(a.draft, {
      icon: {
        path: "assets/logo.svg",
        bytes: textBytes(SAMPLE_ICON_SVG.replace("#2357C6", "#1357C6")),
      },
    });
    expect(comparePublishingDrafts(a.draft, updated.draft)).toMatchObject({
      assets: ["assets/logo.svg"],
      rerunReviewer: false,
      rerunCases: [],
    });
  });
});
