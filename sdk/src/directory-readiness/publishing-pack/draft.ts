import { stableStringifyJson } from "../../widget-runtime/json-utils.js";
import { comparePublishingDrafts } from "./compare.js";
import { savedClaudeAnswers } from "./claude-form.js";
import type { DirectoryAnswer } from "../flows/types.js";
import type {
  PublishingPackCase,
  PublishingPackDraft,
  PublishingPackEdits,
  PublishingPackListing,
  PublishingPackSource,
} from "./types.js";

export function publishingHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      ![...url.searchParams.keys()].some((k) =>
        /token|password|secret|api.?key|signature|^sig$|authorization|^code$/i.test(
          k
        )
      )
    );
  } catch {
    return false;
  }
}

function proposeCases(source: PublishingPackSource): PublishingPackCase[] {
  if (source.plugin?.cases.length) return source.plugin.cases;
  const positive: PublishingPackCase[] = source.server.tools
    .slice(0, 5)
    .map((tool) => ({
      id: `positive:${tool.name}`,
      kind: "positive",
      tools: [tool.name],
      description: tool.description?.trim() || tool.name,
      prompt: `Use ${tool.name} with data from the review workspace.`,
      // Only a publisher or linked eval can supply the observable fixture result.
      expected: "",
    }));
  if (!positive.length) return [];
  return [
    ...positive,
    {
      id: "negative:unrelated",
      kind: "negative",
      tools: [],
      description: "A question that requires no server data",
      prompt: "What is two plus two?",
      expected: "Answer the question without calling this connector.",
    },
  ];
}

export function proposedPublishingVersion(version: string): string | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  if (!match || !Number.isSafeInteger(Number(match[3]) + 1)) return undefined;
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function initialListing(source: PublishingPackSource): PublishingPackListing {
  const tools = source.server.tools.slice(0, 3).map((t) => t.name);
  return {
    version:
      source.directory === "openai" ? source.plugin?.version || "1.0.0" : "",
    displayName: source.server.name,
    description: tools.length
      ? `Connect to ${source.server.name} to use ${tools.join(", ")}.`
      : "",
    subtitle: "",
    publisher: "",
    websiteUrl: "",
    supportUrl: "",
    privacyUrl: "",
    termsUrl: "",
    countries: [],
    releaseNotes: "",
    demoUrl: "",
    reviewerInstructions: "",
    iconPath: "",
    ...source.plugin?.listing,
  };
}

function withCurrentProof(
  before: PublishingPackDraft,
  next: PublishingPackDraft,
  currentChecks: ReadonlySet<string> = new Set()
): PublishingPackDraft {
  const diff = comparePublishingDrafts(before, next);
  const evidence = { ...next.evidence };
  const staleRuns = { ...before.staleRuns };
  if (diff.rerunReviewer && before.evidence.reviewer)
    staleRuns.reviewer = before.evidence.reviewer.runId;
  if (evidence.reviewer && staleRuns.reviewer === evidence.reviewer.runId)
    delete evidence.reviewer;
  if (evidence.video && evidence.video.url !== next.listing.demoUrl)
    delete evidence.video;
  if (evidence.caseResults) {
    for (const result of before.evidence.caseResults ?? []) {
      if (diff.rerunCases.includes(result.caseId))
        staleRuns[`case:${result.caseId}`] = result.runId;
    }
    evidence.caseResults = evidence.caseResults.filter(
      (result) => staleRuns[`case:${result.caseId}`] !== result.runId
    );
  }
  const retiredEvidence = new Set(
    Object.entries(staleRuns)
      .filter(([k]) => k === "reviewer" || k.startsWith("case:"))
      .map(([, runId]) => runId)
  );
  evidence.media = evidence.media.filter(
    (m) => !m.runId || !retiredEvidence.has(m.runId)
  );
  const changed = new Set([
    ...diff.tools.changed,
    ...diff.tools.removed,
    ...diff.tools.added,
  ]);
  evidence.checks = evidence.checks.map((check) => {
    const old = before.evidence.checks.find((c) => c.id === check.id);
    const affected =
      diff.endpointChanged ||
      diff.authenticationChanged ||
      check.toolNames?.some((name) => changed.has(name)) ||
      (check.id === "directory.requirements" &&
        (diff.packageChanged ||
          diff.listingFields.length > 0 ||
          changed.size > 0));
    const key = `check:${check.id}`;
    // Live observations such as tool discovery have no worker run ID. An
    // explicit observation from this generation supersedes the old capture.
    if (!check.runId && currentChecks.has(check.id)) {
      delete staleRuns[key];
      return check;
    }
    if (affected && old) staleRuns[key] = old.runId ?? "";
    return Object.hasOwn(staleRuns, key) &&
      staleRuns[key] === (check.runId ?? "")
      ? {
          ...check,
          status: "unverified",
          observation: "The inputs changed since this check ran.",
          nextAction: "Rerun this check for the current draft.",
        }
      : check;
  });
  return {
    ...next,
    evidence,
    staleRuns: Object.keys(staleRuns).length ? staleRuns : undefined,
  };
}

export function generatePublishingDraft(
  source: PublishingPackSource,
  previous?: PublishingPackDraft,
  directoryAnswers?: readonly DirectoryAnswer[]
): PublishingPackDraft {
  if (!publishingHttpsUrl(source.server.url))
    throw new Error("Choose a public HTTPS MCP endpoint without credentials.");
  if (previous && previous.directory !== source.directory)
    throw new Error("Choose a draft for the same directory.");
  const listing = initialListing(source);
  const cases = proposeCases(source);
  const draft: PublishingPackDraft = {
    ...source,
    ...(previous?.icon && !source.icon && { icon: previous.icon }),
    listing,
    cases,
    editedFields: previous?.editedFields ?? [],
    ...(source.directory === "claude" && {
      directoryAnswers: savedClaudeAnswers(
        directoryAnswers ?? previous?.directoryAnswers ?? []
      ),
    }),
    evidence: source.evidence ??
      previous?.evidence ?? { checks: [], media: [] },
  };
  if (previous) {
    for (const key of Object.keys(listing) as Array<
      keyof PublishingPackListing
    >) {
      if (previous.editedFields.includes(key))
        Object.assign(listing, { [key]: previous.listing[key] });
    }
    if (previous.editedFields.includes("cases")) draft.cases = previous.cases;
    // Keep proposed cases stable across a hosted-tool-only update. Cases can be changed deliberately.
    if (
      !source.plugin &&
      !previous.plugin &&
      previous.server.url === source.server.url &&
      previous.server.connectionFingerprint ===
        source.server.connectionFingerprint
    ) {
      if (previous.cases.length) draft.cases = previous.cases;
      if (previous.listing.description)
        draft.listing.description = previous.listing.description;
    }
    return withCurrentProof(
      previous,
      draft,
      new Set(source.evidence?.checks.map((check) => check.id))
    );
  }
  return draft;
}

export function editPublishingDraft(
  draft: PublishingPackDraft,
  edits: PublishingPackEdits
): PublishingPackDraft {
  const keys = new Set(draft.editedFields);
  const listing = { ...draft.listing };
  for (const key of Object.keys(draft.listing) as Array<
    keyof PublishingPackListing
  >) {
    const value = edits.listing?.[key];
    if (
      value !== undefined &&
      (stableStringifyJson(value) !== stableStringifyJson(listing[key]) ||
        (key === "countries" &&
          !keys.has(key) &&
          !draft.plugin?.listing.countries))
    ) {
      Object.assign(listing, { [key]: value });
      keys.add(key);
    }
  }
  if (
    edits.cases &&
    stableStringifyJson(edits.cases) !== stableStringifyJson(draft.cases)
  )
    keys.add("cases");
  const packageEdit = [...keys].some((key) => key !== "reviewerInstructions");
  if (
    draft.plugin &&
    packageEdit &&
    !keys.has("version") &&
    listing.version === draft.plugin.version
  ) {
    const bumped = proposedPublishingVersion(draft.plugin.version);
    if (bumped) {
      listing.version = bumped;
      keys.add("version");
    }
  }
  const next = {
    ...draft,
    listing,
    cases: edits.cases ?? draft.cases,
    editedFields: [...keys].sort(),
  };
  return withCurrentProof(draft, next);
}
