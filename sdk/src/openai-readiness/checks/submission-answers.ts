/** Grade the saved portal fields independently; package fields may not have been imported. */
import { CHATGPT_PLUGIN_FLOW } from "../../directory-readiness/flows/chatgpt-plugin.js";
import {
  directoryFlowField,
  unconfirmedDeclarations,
} from "../../directory-readiness/flows/fields.js";
import type { DirectoryAnswer } from "../../directory-readiness/flows/types.js";
import { validateDirectoryAnswers } from "../../directory-readiness/flows/validate.js";
import type { OpenAIReadinessFinding } from "../types.js";
import {
  notEvaluated,
  notApplicable,
  satisfied,
  violated,
  type OpenAICheckStamp,
} from "./helpers.js";

// ISO 3166-1 alpha-2. A shape check alone also accepts unassigned codes.
const COUNTRIES = new Set(
  `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
  CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
  GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
  KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
  NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
  SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
  UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/)
);

const FIELDS: Record<string, readonly string[]> = {
  "openai.submission.listing-fields": [
    "listing.displayName",
    "listing.shortDescription",
    "listing.description",
    "listing.category",
    "listing.developer",
  ],
  "openai.submission.urls": [
    "listing.website",
    "listing.privacyPolicy",
    "listing.support",
    "listing.terms",
  ],
  "openai.submission.test-cases": [
    "reviewer.testCases",
    "reviewer.negativeTestCases",
  ],
  "openai.submission.demo-access": [
    "reviewer.loginUrl",
    "reviewer.username",
    "reviewer.passwordSecret",
    "reviewer.demoRecordingUrl",
  ],
  "openai.submission.attestations": ["submit.attestations"],
};

export function gradeOpenAISubmissionAnswers(
  findings: OpenAIReadinessFinding[],
  answers: readonly DirectoryAnswer[],
  stamp: OpenAICheckStamp,
  options: {
    hasPublishedVersion?: boolean;
    needsSignIn?: boolean;
    countries?: unknown;
    annotatedTools?: string[];
    frameDomains?: string[];
  } = {}
): OpenAIReadinessFinding[] {
  const present = new Set(answers.map((answer) => answer.key));
  const hasText = (key: string) => answers.some(
    (answer) => answer.key === key && typeof answer.value === "string" && answer.value.trim()
  );
  const issues = validateDirectoryAnswers(CHATGPT_PLUGIN_FLOW, answers, {
    on: "review",
  });
  const unconfirmed = unconfirmedDeclarations(CHATGPT_PLUGIN_FLOW, answers);
  return findings.map((finding) => {
    if (
      finding.id === "openai.submission.geography" &&
      options.countries !== undefined
    ) {
      return Array.isArray(options.countries) &&
        options.countries.every(
          (country) => typeof country === "string" && COUNTRIES.has(country)
        )
        ? satisfied(
            {
              ...finding,
              title: "Country availability is declared in the package",
            },
            stamp,
            { countries: options.countries, packageDerived: true }
          )
        : violated(
            finding,
            stamp,
            "Use assigned uppercase country codes such as US or GB for package availability."
          );
    }
    const unused =
      finding.id === "openai.submission.annotation-justifications"
        ? options.annotatedTools
        : finding.id === "openai.submission.frame-domain-explanations"
          ? options.frameDomains
          : undefined;
    if (unused?.length === 0) {
      return notApplicable(
        finding,
        stamp,
        "No applicable tools or frame domains were observed in the supplied evidence."
      );
    }
    if (
      finding.id === "openai.submission.release-notes" &&
      options.hasPublishedVersion === false
    ) {
      return notApplicable(
        finding,
        stamp,
        "This is a first submission, so there is no previous version to describe."
      );
    }
    if (finding.id === "openai.submission.release-notes" &&
        present.has("reviewer.releaseNotes") && !hasText("reviewer.releaseNotes")) {
      return violated(finding, stamp, "Summarize what changed in this update for the reviewer.");
    }
    const demo = finding.id === "openai.submission.demo-access";
    const hasLogin = hasText("reviewer.loginUrl");
    if (demo && options.needsSignIn && !hasLogin) {
      return violated(finding, stamp, "Provide a dedicated test account and sign-in instructions in OpenAI Review details.");
    }
    const keys =
      demo && options.needsSignIn === false
        ? ["reviewer.demoRecordingUrl"]
        : finding.id === "openai.submission.release-notes"
          ? ["reviewer.releaseNotes"]
          : FIELDS[finding.id];
    if (!keys) {
      if (finding.id === "openai.submission.domain-token") {
        const token = answers.find(
          (answer) => answer.key === "mcp.verificationToken"
        )?.value;
        return typeof token === "string" && token.trim()
          ? satisfied(finding, stamp)
          : violated(
              finding,
              stamp,
              "Record the domain-verification token so the challenge can be checked."
            );
      }
      const reason = ANSWER_GAPS[finding.id];
      return reason ? notEvaluated(finding, stamp, reason) : finding;
    }
    const knownIssues = issues.filter((issue) => {
      if (!keys.includes(issue.key)) return false;
      const field = directoryFlowField(CHATGPT_PLUGIN_FLOW, issue.key);
      return field?.managedBy !== "package" || present.has(issue.key);
    });
    const pending = unconfirmed.filter(
      (entry) => keys.includes(entry.key) && entry.origin !== undefined
    );
    if (knownIssues.length || pending.length) {
      const lines = knownIssues.map((issue) => {
        const field = directoryFlowField(CHATGPT_PLUGIN_FLOW, issue.key);
        return `${field?.reviewLabel ?? field?.label ?? issue.key}: ${issue.message}`;
      });
      if (pending.length)
        lines.push(
          "Confirm the current attestation wording before submitting."
        );
      return violated(finding, stamp, lines.join(" "), { issues: knownIssues });
    }
    const unknown = keys.filter(
      (key) =>
        directoryFlowField(CHATGPT_PLUGIN_FLOW, key)?.managedBy === "package" &&
        !present.has(key)
    );
    if (unknown.length) {
      return notEvaluated(
        finding,
        stamp,
        "Package values were not imported into this rehearsal, so these fields cannot be graded from the saved answers.",
        { missingInput: "package fields", fields: unknown }
      );
    }
    if (demo && options.needsSignIn === undefined && !hasLogin) {
      return notEvaluated(finding, stamp, "Confirm whether reviewers need to sign in. If so, enter test credentials in OpenAI Review details.");
    }
    return satisfied(finding, stamp, { fields: keys });
  });
}

/** These facts are not answers on this form. Name the actual evidence needed. */
const ANSWER_GAPS: Record<string, string> = {
  "openai.submission.test-case-quality":
    "This rehearsal has no execution evidence for the negative test cases. Run them as the reviewer and inspect how each failure is handled.",
  "openai.submission.account":
    "Publisher identity verification and publishing permissions must be checked in OpenAI's dashboard. A developer name does not verify either.",
  "openai.submission.geography":
    "This rehearsal has no country availability evidence. Check the intended countries in the publisher dashboard.",
  "openai.submission.attestation-truth":
    "Confirming attestations records a declaration. A reviewer must establish whether those declarations are true.",
  "openai.submission.scan-currency":
    "This rehearsal has no timestamp for the directory's tool scan. Check the latest scan in the publisher dashboard.",
  "openai.submission.privacy-disclosure":
    "The declared data types have not been compared with the privacy policy. Review both before submitting.",
  "openai.submission.annotation-justifications":
    "This rehearsal has no review justifications for destructive or open-world tools. Check the applicable tools and their justifications in the publisher dashboard.",
  "openai.submission.frame-domain-explanations":
    "This rehearsal has no review explanations for embedded frame domains. Check the applicable domains and their explanations in the publisher dashboard.",
};
