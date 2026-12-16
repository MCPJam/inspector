import type { DirectoryAnswer } from "../flows/types.js";

/** Project-scoped archival data. Media bytes and reviewer credentials travel separately. */
export type PublishingPackDirectory = "openai" | "claude";
export type PublishingCheckStatus = "passed" | "failed" | "unverified";

export interface PublishingPackTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: Record<string, unknown>;
}

export interface PublishingPackListing {
  displayName: string;
  subtitle: string;
  description: string;
  version: string;
  publisher: string;
  websiteUrl: string;
  supportUrl: string;
  privacyUrl: string;
  termsUrl: string;
  countries: string[];
  releaseNotes: string;
  demoUrl: string;
  reviewerInstructions: string;
  iconPath: string;
}

export interface PublishingPackCase {
  id: string;
  kind: "positive" | "negative";
  description: string;
  prompt: string;
  expected: string;
  tools: string[];
}

export interface PublishingPackObservation {
  id: string;
  title: string;
  status: PublishingCheckStatus;
  observation: string;
  nextAction: string;
  runId?: string;
  toolNames?: string[];
  required?: boolean;
}

export interface PublishingPackMedia {
  /** Worker run that owns this attachment. */
  runId?: string;
  id: string;
  filename: string;
  approved: boolean;
  kind: "screenshot" | "recording";
}

export interface PublishingPackEvidence {
  checks: PublishingPackObservation[];
  media: PublishingPackMedia[];
  reviewer?: {
    evidenceSource?: "emulator-case";
    reviewerAttemptId?: string;
    signIn?: "automatic" | "human-assisted";
    redactedResult?: { expectedValueMatched: boolean | null; toolReturnedError: boolean | null };
    runId: string;
    status: PublishingCheckStatus;
    scope: "anonymous" | "organization" | "account";
    observation: string;
    toolName?: string;
  };
  caseResults?: { caseId: string; runId: string; status: PublishingCheckStatus; observation: string }[];
  video?: { url: string; status: PublishingCheckStatus; observation: string };
}

export interface PublishingPackPlugin {
  /** Immutable source archive selected for this project. */
  sourceVersionId?: string;
  name: string;
  /** Version already present in the imported package. */
  version: string;
  bundleHash: string;
  listing: Partial<PublishingPackListing>;
  category?: string;
  capabilities?: string[];
  starterPrompts?: string[];
  cases: PublishingPackCase[];
  /** Root-relative file names and content hashes, never raw source or asset bytes. */
  files: Record<string, string>;
  /** MCP keys and endpoints decide where server-specific review cases go. */
  servers: Record<string, string>;
}

export interface PublishingPackSource {
  submissionMode?: "initial" | "update";
  icon?: { path: string; digest: string };
  directory: PublishingPackDirectory;
  server: {
    name: string;
    url: string;
    authentication: string;
    revision?: string;
    /** Opaque digest of the reviewer connection; contains no credential. */
    connectionFingerprint?: string;
    tools: PublishingPackTool[];
  };
  plugin?: PublishingPackPlugin;
  evidence?: PublishingPackEvidence;
}

export interface PublishingPackDraft extends PublishingPackSource {
  directoryAnswers?: Pick<DirectoryAnswer, "key" | "value" | "origin">[];
  listing: PublishingPackListing;
  cases: PublishingPackCase[];
  evidence: PublishingPackEvidence;
  /** Listing keys and "cases" explicitly changed by a publisher. */
  editedFields: string[];
  /** Reject a superseded run when another refresh reads the same stored receipt again. */
  staleRuns?: Record<string, string>;
}

export interface PublishingPackEdits {
  listing?: Partial<PublishingPackListing>;
  cases?: PublishingPackCase[];
}

export interface PublishingPackGap {
  id: string;
  status: "failed" | "unverified";
  observation: string;
  nextAction: string;
}

export interface PublishingPackComparison {
  tools: { added: string[]; removed: string[]; changed: string[] };
  toolFields?: { name: string; paths: string[] }[];
  authenticationChanged: boolean;
  endpointChanged: boolean;
  listingFields: string[];
  skills: string[];
  assets: string[];
  changedCases: string[];
  rerunCases: string[];
  rerunReviewer: boolean;
  packageChanged: boolean;
}
