import { OPENAI_SUBMISSION_TEST_CASES } from "../../openai-readiness/profile.js";
import { publishingHttpsUrl } from "./draft.js";
import { matchesFormat } from "../flows/validate.js";
import type { PublishingPackDraft, PublishingPackGap } from "./types.js";

export function publishingPackGaps(
  draft: PublishingPackDraft
): PublishingPackGap[] {
  const { listing, cases, evidence, server } = draft;
  const gaps: PublishingPackGap[] = [];
  function missing(id: string, observation: string, nextAction: string) {
    gaps.push({ id, status: "unverified", observation, nextAction });
  }
  for (const key of ["displayName", "description", "publisher"] as const) {
    if (!listing[key].trim())
      missing(
        `listing.${key}`,
        `Missing ${key}.`,
        "Fill in the listing details."
      );
  }
  for (const key of [
    "websiteUrl",
    "supportUrl",
    "privacyUrl",
    ...(draft.directory === "openai" ? ["termsUrl" as const] : []),
  ] as const) {
    if (
      draft.directory === "claude" &&
      (key === "supportUrl" || key === "websiteUrl")
    ) {
      const value = listing[key].trim();
      const email =
        key === "supportUrl" &&
        !value.includes("/") &&
        matchesFormat("email", value);
      if (!email && !publishingHttpsUrl(value.replace(/^http:/i, "https:"))) {
        missing(
          `listing.${key}`,
          key === "supportUrl"
            ? "Missing a support URL or email address."
            : "Missing a public company website.",
          key === "supportUrl"
            ? "Enter the publisher's support URL or email address."
            : "Enter the publisher's website URL."
        );
      }
      continue;
    }
    if (!publishingHttpsUrl(listing[key]))
      missing(
        `listing.${key}`,
        `Missing a public HTTPS ${key}.`,
        "Add the publisher's own link."
      );
  }
  if (
    draft.plugin &&
    Object.keys(draft.plugin.servers).length > 0 &&
    !Object.values(draft.plugin.servers).includes(server.url)
  ) {
    gaps.push({
      id: "server.package-match",
      status: "failed",
      observation: "The selected server does not match this plugin version.",
      nextAction: "Choose the MCP endpoint declared in the imported package.",
    });
  }
  if (server.tools.length === 0)
    missing(
      "server.tools",
      "No tools were discovered with this connection.",
      "Connect the server and repeat tool discovery."
    );
  if (draft.directory === "openai") {
    if (!listing.iconPath)
      missing(
        "listing.icon",
        "No plugin icon selected.",
        "Choose the icon to include in the plugin ZIP."
      );
    if (
      !listing.countries.length &&
      !draft.editedFields.includes("countries") &&
      !draft.plugin?.listing.countries
    ) {
      missing(
        "publication.countries",
        "Country availability has not been confirmed.",
        "Choose the countries or explicitly confirm worldwide availability."
      );
    }
    for (const [kind, count] of [
      ["positive", OPENAI_SUBMISSION_TEST_CASES.successCount],
      ["negative", OPENAI_SUBMISSION_TEST_CASES.failureCount],
    ] as const) {
      if (draft.submissionMode === "update") continue;
      const complete = cases.filter(
        (c) =>
          c.kind === kind &&
          c.prompt.trim() &&
          c.description.trim() &&
          (kind === "negative" ||
            (c.expected.trim() &&
              c.tools.length > 0 &&
              c.tools.every((name) =>
                server.tools.some((t) => t.name === name)
              )))
      ).length;
      if (complete !== count)
        missing(
          `cases.${kind}`,
          `${complete} of ${count} complete ${kind} cases for initial review.`,
          "Edit the reviewer cases and their expected results."
        );
    }
    const video = evidence.video;
    if (
      !publishingHttpsUrl(listing.demoUrl) ||
      video?.url !== listing.demoUrl ||
      video.status !== "passed"
    ) {
      gaps.push({
        id: "demo.playback",
        status:
          video?.url === listing.demoUrl && video.status === "failed"
            ? "failed"
            : "unverified",
        observation:
          video?.url === listing.demoUrl
            ? video.observation
            : "Signed-out playback has not been verified.",
        nextAction:
          "Host the approved recording, enter its review URL and verify signed-out playback.",
      });
    }
  } else if (!cases.some((c) => c.prompt.trim() && c.expected.trim())) {
    missing(
      "cases.positive",
      "No reviewer case has an expected result.",
      "Describe an observable result from the review workspace."
    );
  }
  const auth = server.authentication.toLowerCase();
  if (!auth || auth === "unknown")
    missing(
      "server.authentication",
      "The connection's authentication mode is unknown.",
      "Verify the server's sign-in configuration."
    );
  const proof = evidence.reviewer;
  const anonymous = ["none", "anonymous", "public", "no-auth"].includes(auth);
  const identified =
    proof &&
    (anonymous
      ? proof.scope === "anonymous"
      : proof.scope === "organization" || proof.scope === "account");
  if (
    !proof?.runId ||
    proof.status !== "passed" ||
    !identified ||
    !server.tools.some(
      (t) => t.name === proof.toolName && t.annotations?.readOnlyHint === true
    )
  ) {
    gaps.push({
      id: "reviewer.access",
      status: proof?.status === "failed" ? "failed" : "unverified",
      observation:
        proof?.observation || "The reviewer workflow has no current proof.",
      nextAction:
        "Rehearse from a signed-out emulator with a read-only tool and a recognizable result.",
    });
  }
  if (!evidence.checks.some((c) => c.id === "directory.requirements")) {
    missing(
      "directory.requirements",
      "Required directory fields and checks have not been assessed.",
      "Run directory checks on this draft."
    );
  }
  for (const check of evidence.checks) {
    if (check.status !== "passed" && check.required !== false) {
      gaps.push({
        id: check.id,
        status: check.status,
        observation: check.observation,
        nextAction: check.nextAction,
      });
    }
  }
  return gaps;
}
