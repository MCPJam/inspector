/**
 * Plugin UI checks.
 *
 * Static resource declarations and observations from consented reviewer rehearsals.
 */

import { gradeEmulatorUi, type EmulatorWidgetReceipt } from "./emulator-ui.js";
import { openaiPolicySource } from "../manifest.js";
import { OPENAI_APP_HTML_MIME } from "../profile.js";
import { openaiPortalIssue } from "../portal-errors.js";
import {
  OPENAI_READINESS_INPUTS,
  type OpenAIReadinessFinding,
} from "../types.js";
import {
  derivedFrom,
  informational,
  missingInput,
  notApplicable,
  notEvaluated,
  satisfied,
  violated,
  type OpenAICheckDefinition,
  type OpenAICheckStamp,
} from "./helpers.js";

/** One UI resource the server serves, as the scan saw it. */
export interface OpenAIUiResourceEvidence {
  uri: string;
  mimeType?: string;
  /** `_meta.ui.domain`. */
  domain?: string;
  /** Domains named in the resource's declared content security policy. */
  declaredCspDomains?: string[];
  /** Domains the rendered template was observed loading. */
  observedDomains?: string[];
  /** Domains the template embeds in a frame. */
  frameDomains?: string[];
  /** Tools that reference this resource. */
  referencedByTools?: string[];
  /** Whether the tool's `outputSchema` covers the data the template renders. */
  outputSchemaCoversRenderedData?: boolean;
  /** Whether the tool's text response is useful with no UI rendered. */
  usefulWithoutUi?: boolean;
}

export interface OpenAIAppsUiEvidence {
  resources?: OpenAIUiResourceEvidence[];
  emulatorReceipts?: EmulatorWidgetReceipt[];
  /** Some servers publish template URIs only in their tool declarations. */
  referencedByTools?: Record<string, string[]>;
  /** Screenshots the submission supplies, from the profile. */
  screenshotCount?: number;
}

const MIME_PROFILE: OpenAICheckDefinition = {
  id: "openai.ui.mime",
  title: `Every UI resource declares ${OPENAI_APP_HTML_MIME}`,
  lane: "runtime-compatibility",
  class: "runtime-blocker",
  source: openaiPolicySource("build/chatgpt-ui", "§Resources"),
  provenance: "wire",
};

const DOMAIN_PRESENT: OpenAICheckDefinition = {
  id: "openai.ui.domain-present",
  title: "Every UI resource declares _meta.ui.domain",
  lane: "runtime-compatibility",
  class: "runtime-blocker",
  source: openaiPolicySource("reference", "§UI metadata"),
  provenance: "wire",
};

const DOMAIN_UNIQUE: OpenAICheckDefinition = {
  id: "openai.ui.domain-unique",
  title: "No two UI resources share a _meta.ui.domain",
  lane: "directory-policy",
  class: "required",
  source: openaiPolicySource("reference", "§UI metadata"),
  provenance: "wire",
};

const CSP_EXACT: OpenAICheckDefinition = {
  id: "openai.ui.csp-exact",
  title: "Observed widget requests match the applicable CSP directive",
  lane: "directory-policy",
  class: "required",
  source: openaiPolicySource("build/chatgpt-ui", "§Content security policy"),
  provenance: "browser",
};

const OUTPUT_SCHEMA_CONSISTENT: OpenAICheckDefinition = {
  id: "openai.ui.output-schema",
  title:
    "The tool returns structuredContent that conforms to its declared outputSchema",
  lane: "directory-policy",
  class: "required",
  source: openaiPolicySource("reference", "§Tool results"),
  provenance: "browser",
  intrusiveness: "read-only",
};

const USEFUL_WITHOUT_UI: OpenAICheckDefinition = {
  id: "openai.ui.useful-without-ui",
  title: "Tools remain useful where no UI is rendered",
  lane: "directory-policy",
  class: "required",
  source: openaiPolicySource(
    "build/mcp-server",
    "§Return useful results without UI"
  ),
  provenance: "browser",
  intrusiveness: "read-only",
};

const SCREENSHOTS_WITH_UI: OpenAICheckDefinition = {
  id: "openai.ui.screenshots",
  title: "Screenshots accompany a submission that renders a UI template",
  lane: "submission-artifacts",
  class: "required",
  source: openaiPolicySource("deploy/submission-errors", "§Images"),
  provenance: "declared",
  intrusiveness: "passive",
};

const ALL: OpenAICheckDefinition[] = [
  MIME_PROFILE,
  DOMAIN_PRESENT,
  DOMAIN_UNIQUE,
  CSP_EXACT,
  OUTPUT_SCHEMA_CONSISTENT,
  USEFUL_WITHOUT_UI,
  SCREENSHOTS_WITH_UI,
];

export function runOpenAIAppsUiChecks(
  evidence: OpenAIAppsUiEvidence | undefined,
  stamp: OpenAICheckStamp
): OpenAIReadinessFinding[] {
  if (!evidence?.resources) {
    return ALL.map((definition) =>
      notEvaluated(
        definition,
        stamp,
        "this run observed no UI resources",
        missingInput(OPENAI_READINESS_INPUTS.serverUrl)
      )
    );
  }

  const byUri = new Map(
    evidence.resources.map((resource) => [resource.uri, resource])
  );
  const receipts = evidence.emulatorReceipts ?? [];
  for (const receipt of receipts) {
    const known = byUri.get(receipt.uri);
    if (receipt.template)
      byUri.set(receipt.uri, {
        ...known,
        ...receipt.template,
        uri: receipt.uri,
        referencedByTools: evidence.referencedByTools?.[receipt.uri] ??
          known?.referencedByTools ?? [receipt.tool],
      });
  }
  const resources = [...byUri.values()];
  const unread = Object.entries(evidence.referencedByTools ?? {})
    .filter(([uri]) => !byUri.has(uri))
    .map(([uri, referencedByTools]) => ({ uri, referencedByTools }));
  if (!resources.length && unread.length) {
    return ALL.map((definition) =>
      notEvaluated(
        definition,
        stamp,
        "A tool references a template missing from resources/list. Rehearse that widget tool to read its template.",
        { resources: unread.map(({ uri }) => uri) }
      )
    );
  }

  if (resources.length === 0) {
    // A plugin with no UI is an ordinary shape, and most of these rules simply
    // do not apply to it. The screenshot rule INVERTS: screenshots without a
    // template are the exclusion the portal reports.
    const findings = ALL.filter(
      (definition) => definition !== SCREENSHOTS_WITH_UI
    ).map((definition) =>
      notApplicable(definition, stamp, "this submission renders no UI template")
    );
    findings.push(
      (evidence.screenshotCount ?? 0) > 0
        ? violated(
            SCREENSHOTS_WITH_UI,
            stamp,
            "Screenshots were supplied for a submission that renders no UI template; remove them or add the template.",
            {
              portalIssues: [
                openaiPortalIssue("exclusion-screenshots-without-ui", {
                  observed: evidence.screenshotCount,
                }),
              ],
            }
          )
        : notApplicable(
            SCREENSHOTS_WITH_UI,
            stamp,
            "this submission renders no UI template and supplies no screenshots"
          )
    );
    return findings;
  }

  const findings: OpenAIReadinessFinding[] = [];

  const wrongMime = resources.filter(
    (resource) =>
      (resource.mimeType ?? "").replace(/\s+/g, "").toLowerCase() !==
      OPENAI_APP_HTML_MIME
  );
  findings.push(
    wrongMime.length === 0
      ? derivedFrom(
          satisfied(MIME_PROFILE, stamp, { resources: resources.length }),
          "apps-conformance:apps-resource-mime"
        )
      : violated(
          MIME_PROFILE,
          stamp,
          `Declare \`${OPENAI_APP_HTML_MIME}\` on: ${wrongMime.map((resource) => resource.uri).join(", ")}. \`text/html\` alone does not tell the host the payload is an app.`,
          {
            portalIssues: wrongMime.map((resource) =>
              openaiPortalIssue("mcp-ui-mime-invalid", {
                subject: resource.uri,
                observed: resource.mimeType,
              })
            ),
          }
        )
  );

  const noDomain = resources.filter((resource) => !resource.domain);
  findings.push(
    noDomain.length === 0
      ? satisfied(DOMAIN_PRESENT, stamp, { resources: resources.length })
      : violated(
          DOMAIN_PRESENT,
          stamp,
          `Declare \`_meta.ui.domain\` on: ${noDomain.map((resource) => resource.uri).join(", ")}.`,
          {
            portalIssues: noDomain.map((resource) =>
              openaiPortalIssue("mcp-ui-domain-missing", {
                subject: resource.uri,
              })
            ),
          }
        )
  );

  // The half a check is likely to miss, and the half with a security
  // consequence: two resources sharing a domain share a sandbox, and then one
  // template can read the other's storage.
  const byDomain = new Map<string, string[]>();
  for (const resource of resources) {
    if (!resource.domain) continue;
    byDomain.set(resource.domain, [
      ...(byDomain.get(resource.domain) ?? []),
      resource.uri,
    ]);
  }
  const shared = [...byDomain.entries()].filter(([, uris]) => uris.length > 1);
  findings.push(
    shared.length === 0
      ? satisfied(DOMAIN_UNIQUE, stamp, { domains: byDomain.size })
      : violated(
          DOMAIN_UNIQUE,
          stamp,
          `These domains are declared by more than one resource, so those templates share a sandbox: ${shared
            .map(([domain, uris]) => `${domain} (${uris.join(", ")})`)
            .join("; ")}.`,
          {
            portalIssues: shared.map(([domain]) =>
              openaiPortalIssue("mcp-ui-domain-duplicate", { subject: domain })
            ),
          }
        )
  );

  const coverage = [...resources, ...unread];
  findings.push(
    gradeEmulatorUi(coverage, receipts, "network", CSP_EXACT, stamp),
    gradeEmulatorUi(
      coverage,
      receipts,
      "outputSchema",
      OUTPUT_SCHEMA_CONSISTENT,
      stamp
    ),
    gradeEmulatorUi(
      coverage,
      receipts,
      "withoutWidget",
      USEFUL_WITHOUT_UI,
      stamp
    )
  );

  findings.push(
    (evidence.screenshotCount ?? 0) > 0
      ? satisfied(SCREENSHOTS_WITH_UI, stamp, {
          screenshots: evidence.screenshotCount,
        })
      : informational(
          SCREENSHOTS_WITH_UI,
          stamp,
          { screenshots: 0 },
          "This submission renders a UI template and supplies no screenshots; a reviewer will have nothing to look at."
        )
  );

  return findings.map((finding) => {
    const definition = [MIME_PROFILE, DOMAIN_PRESENT, DOMAIN_UNIQUE].find(
      (item) => item.id === finding.id
    );
    return unread.length && definition && finding.status === "satisfied"
      ? notEvaluated(
          definition,
          stamp,
          "Some referenced templates still need to be read in a rehearsal.",
          { resources: unread.map(({ uri }) => uri) }
        )
      : finding;
  });
}
