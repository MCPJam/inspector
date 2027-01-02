import { describe, expect, it } from "vitest";
import {
  CHATGPT_PLUGIN_FLOW,
  CLAUDE_CONNECTOR_FLOW,
  type PlacedFinding,
} from "@mcpjam/sdk";

import {
  changedFindingInputs,
  submissionFindingInputs,
} from "../submission-finding-inputs.js";

type DirectoryReadinessFinding = PlacedFinding["finding"];

const finding: DirectoryReadinessFinding = {
  id: "openai.package.manifest",
  lane: "plugin-package",
  class: "required",
  status: "satisfied",
  title: "Manifest",
  source: {},
  provenance: "static",
  intrusiveness: "passive",
  evaluatedAt: "2026-11-13T00:00:00.000Z",
  engineVersion: "test",
};

describe("durable finding input fingerprints", () => {
  it("invalidates answer checks that actually read package metadata", () => {
    const derived = { ...finding, id: "openai.submission.urls", details: { packageDerived: true } };
    const context = { flow: CHATGPT_PLUGIN_FLOW, answers: [], pluginVersionId: "a" };
    const stored = { ...derived, inputs: submissionFindingInputs(derived, context) };
    const { details: _details, ...compact } = stored;
    expect(changedFindingInputs(compact, context)).toEqual([]);
    expect(changedFindingInputs(compact, { ...context, pluginVersionId: "b" })).toEqual(["pluginVersionId"]);
  });
  it("invalidates a package finding when the selected version changes", () => {
    const context = {
      flow: CHATGPT_PLUGIN_FLOW,
      answers: [],
      pluginVersionId: "version-a",
    };
    const stored = {
      ...finding,
      inputs: submissionFindingInputs(finding, context),
    };
    expect(changedFindingInputs(stored, context)).toEqual([]);
    expect(
      changedFindingInputs(stored, {
        ...context,
        pluginVersionId: "version-b",
      }),
    ).toEqual(["pluginVersionId"]);
  });

  it("tracks edits to the website and terms of service in the listing link check", () => {
    const links = { ...finding, id: "openai.submission.urls" };
    const context = { flow: CHATGPT_PLUGIN_FLOW, answers: [] };
    const stored = { ...links, inputs: submissionFindingInputs(links, context) };
    expect(
      stored.inputs.filter(({ kind }) => kind === "answer").map(({ key }) => key),
    ).toEqual(["listing.website", "listing.privacyPolicy", "listing.support", "listing.terms"]);
    expect(
      changedFindingInputs(stored, {
        ...context,
        answers: [
          { key: "listing.website", value: "https://example.com", origin: "set" },
          { key: "listing.terms", value: "https://example.com/terms", origin: "set" },
        ],
      })
    ).toEqual(["listing.website", "listing.terms"]);
  });

  it("leaves unrelated findings current after a package change", () => {
    const endpoint = { ...finding, id: "openai.endpoint.https" };
    const context = {
      flow: CHATGPT_PLUGIN_FLOW,
      answers: [],
      pluginVersionId: "version-a",
    };
    const stored = {
      ...endpoint,
      inputs: submissionFindingInputs(endpoint, context),
    };
    expect(
      changedFindingInputs(stored, {
        ...context,
        pluginVersionId: "version-b",
      }),
    ).toEqual([]);
  });

  it("invalidates persisted findings when the rules change", () => {
    const context = {
      flow: CLAUDE_CONNECTOR_FLOW,
      answers: [],
      flowVersion: "older-rules",
    };
    const stored = {
      ...finding,
      inputs: submissionFindingInputs(finding, context),
    };
    expect(
      changedFindingInputs(stored, {
        ...context,
        flowVersion: CLAUDE_CONNECTOR_FLOW.version,
      }),
    ).toEqual([CLAUDE_CONNECTOR_FLOW.id]);
  });
});
