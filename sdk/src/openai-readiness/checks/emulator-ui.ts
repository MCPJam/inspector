import {
  informational,
  notApplicable,
  notEvaluated,
  satisfied,
  violated,
  type OpenAICheckDefinition,
  type OpenAICheckStamp,
} from "./helpers.js";
import type { OpenAIUiResourceEvidence } from "./apps-ui.js";

export type EmulatorCheckState =
  "passed" | "failed" | "unverified" | "not-applicable";
export interface WidgetDomainObservation {
  directive: "connect" | "resource" | "frame";
  origin: string;
}
export interface EmulatorWidgetReceipt {
  uri: string;
  tool: string;
  caseId: string;
  engine: "mcpjam-emulator";
  outputSchema: EmulatorCheckState;
  withoutWidget: EmulatorCheckState;
  renderStatus?: string;
  template?: { mimeType?: string; domain?: string };
  network?: {
    complete: boolean;
    observed: WidgetDomainObservation[];
    violations: WidgetDomainObservation[];
    unused: WidgetDomainObservation[];
  };
}

type Field = "network" | "outputSchema" | "withoutWidget";

function legacyState(
  resource: OpenAIUiResourceEvidence,
  field: Field
): EmulatorCheckState {
  if (field === "network") {
    if (!resource.observedDomains) return "unverified";
    return resource.observedDomains.some(
      (origin) => !resource.declaredCspDomains?.includes(origin)
    )
      ? "failed"
      : "passed";
  }
  // Older evidence compared rendered data (including component-only _meta)
  // with outputSchema. It cannot establish conformance of structuredContent.
  if (field === "outputSchema") return "unverified";
  return resource.usefulWithoutUi === undefined
    ? "unverified"
    : resource.usefulWithoutUi
      ? "passed"
      : "failed";
}

export function gradeEmulatorUi(
  resources: OpenAIUiResourceEvidence[],
  receipts: readonly EmulatorWidgetReceipt[],
  field: Field,
  definition: OpenAICheckDefinition,
  stamp: OpenAICheckStamp
) {
  const rows = resources.flatMap((resource) =>
    (resource.referencedByTools?.length
      ? resource.referencedByTools
      : [undefined]
    ).flatMap((tool) => {
      const observed = receipts.filter(
        (receipt) =>
          receipt.uri === resource.uri && (!tool || receipt.tool === tool)
      );
      if (!observed.length) {
        const unused =
          field === "network" && resource.observedDomains
            ? (resource.declaredCspDomains?.filter(
                (origin) => !resource.observedDomains?.includes(origin)
              ) ?? [])
            : [];
        return [
          {
            subject: tool ?? resource.uri,
            caseId: undefined as string | undefined,
            state: legacyState(resource, field),
            unused,
            observed: [] as WidgetDomainObservation[],
            violations: [] as WidgetDomainObservation[],
          },
        ];
      }
      return observed.map((receipt) => ({
        subject: receipt.tool,
        caseId: receipt.caseId,
        state:
          field !== "network"
            ? receipt[field]
            : receipt.network?.violations.length
              ? ("failed" as const)
              : receipt.network?.complete
                ? ("passed" as const)
                : ("unverified" as const),
        unused:
          field === "network"
            ? (receipt.network?.unused.map(
                ({ directive, origin }) => directive + " " + origin
              ) ?? [])
            : [],
        observed: field === "network" ? (receipt.network?.observed ?? []) : [],
        violations:
          field === "network" ? (receipt.network?.violations ?? []) : [],
      }));
    })
  );
  const details = {
    engine: receipts.length ? "mcpjam-emulator" : undefined,
    observations: rows,
    resources: resources.length,
  };
  const failures = rows
    .filter((row) => row.state === "failed")
    .map((row) => row.subject);
  if (failures.length) {
    const reason =
      field === "network"
        ? "requested an origin outside its applicable CSP directive. Check the reported origin and directive."
        : field === "outputSchema"
          ? "returned structuredContent that did not match the declared outputSchema. Correct the schema or tool result."
          : "did not deliver the expected result with the widget hidden. Return the task result in text or structuredContent.";
    return violated(
      definition,
      stamp,
      failures.join(", ") + " " + reason,
      details
    );
  }
  if (rows.some((row) => row.state === "unverified")) {
    const detail =
      field === "network"
        ? "Open each referenced widget in a reviewer rehearsal to observe its requests."
        : field === "outputSchema"
          ? "Run a read-only reviewer case for each widget tool to validate its structuredContent."
          : "Set an expected visible value and run each widget tool with its widget hidden.";
    return notEvaluated(definition, stamp, detail, {
      ...details,
      missingInput: "reviewerWidgetRehearsal",
    });
  }
  if (rows.every((row) => row.state === "not-applicable"))
    return notApplicable(
      definition,
      stamp,
      "None of the exercised widget tools declared an outputSchema."
    );
  const unused = [...new Set(rows.flatMap((row) => row.unused))];
  if (unused.length)
    return informational(
      definition,
      stamp,
      details,
      "This rehearsal did not visit " +
        unused.join(", ") +
        ". Other widget interactions may use these origins."
    );
  return satisfied(definition, stamp, details);
}
