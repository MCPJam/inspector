import { CLAUDE_CONNECTOR_FLOW } from "../flows/claude-connector.js";
import { withDirectoryFlowDefaults } from "../flows/fields.js";
import type { DirectoryAnswer } from "../flows/types.js";
import type { PublishingPackDraft, PublishingPackListing } from "./types.js";

// Only answers intended for the public directory form can travel in a team pack.
// The reviewer matcher, fixture inputs and project secrets are internal to rehearsal.
const exportedKeys = new Set([
  "connection.serverUrl",
  "connection.differentUrls",
  "listing.name",
  "listing.slug",
  "listing.oneLiner",
  "listing.description",
  "listing.categories",
  "listing.authorName",
  "listing.authorUrl",
  "listing.iconUrl",
  "listing.documentationUrl",
  "listing.enterpriseAuthDocsUrl",
  "listing.support",
  "listing.privacyPolicyUrl",
  "useCases.pairs",
  "useCases.prerequisites",
  "useCases.access",
  "company.name",
  "company.website",
  "company.contactName",
  "company.contactEmail",
  "company.role",
  "company.anthropicContact",
  "authentication.requirement",
  "authentication.oauthClient",
  "dataHandling.apiOwnership",
  "dataHandling.healthData",
  "dataHandling.sponsored",
  "testLaunch.instructions",
  "testLaunch.selfTested",
  "compliance.acknowledgments",
  "compliance.additionalNotes",
]);

export function savedClaudeAnswers(answers: readonly DirectoryAnswer[]) {
  return answers
    .filter((a) => exportedKeys.has(a.key))
    .map(({ key, value, origin }) => ({ key, value, origin }));
}

const listingByKey: Record<string, keyof PublishingPackListing> = {
  "listing.name": "displayName",
  "listing.oneLiner": "subtitle",
  "listing.description": "description",
  "listing.authorName": "publisher",
  "company.website": "websiteUrl",
  "listing.support": "supportUrl",
  "listing.privacyPolicyUrl": "privacyUrl",
  "testLaunch.instructions": "reviewerInstructions",
};

export function claudePublishingForm(draft: PublishingPackDraft) {
  const defaults = withDirectoryFlowDefaults(
    CLAUDE_CONNECTOR_FLOW,
    draft.directoryAnswers ?? []
  );
  const saved = new Map(defaults.map((answer) => [answer.key, answer]));
  return CLAUDE_CONNECTOR_FLOW.steps.flatMap((step) => {
    const fields = step.fields.filter(
      (field) => exportedKeys.has(field.key) && field.control !== "secret"
    );
    const answers = fields.map((field) => {
      const prior = saved.get(field.key);
      const listingKey = listingByKey[field.key];
      const edited = listingKey && draft.editedFields.includes(listingKey);
      let value = prior?.value ?? null;
      let origin: DirectoryAnswer["origin"] | "draft" | null =
        prior?.origin ?? null;
      if (field.key === "connection.serverUrl" && value !== draft.server.url) {
        value = draft.server.url;
        origin = "draft";
      } else if (listingKey && (edited || !prior)) {
        value = draft.listing[listingKey];
        origin = edited ? "set" : "draft";
      }
      return {
        key: field.key,
        label: field.reviewLabel ?? field.label,
        value,
        origin: value === null || value === "" ? null : origin,
      };
    });
    return answers.length
      ? [{ step: step.id, title: step.title, answers }]
      : [];
  });
}
