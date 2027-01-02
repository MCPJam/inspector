import type {
  HostConfigDtoWithCatalogFacts,
  HostComparisonSubject,
  HostConfigFieldDef,
} from "@/lib/host-config-field-schema";
import { getCaniuseSupportLevel } from "./caniuse-capability-catalog";
import { EVENT_DELIVERY_MODES } from "@mcpjam/sdk/browser";
import { eventModes, extensionFieldId, fieldExtensionEvidence } from "./caniuse-extension-probes";
import { NOT_SUPPORTED } from "@/lib/host-config-field-schema";

const BASELINE = "preset:mcpjam";
const PROTOCOL = "supportedProtocolVersions";
const EVENTS = extensionFieldId("events");

export function capabilitySlices(
  field: HostConfigFieldDef,
  subjects: readonly HostComparisonSubject[],
) {
  if (field.id === EVENTS) return ["any", ...EVENT_DELIVERY_MODES];
  if (field.kind.kind === "mode-set") return ["any", ...field.kind.modes];
  if (field.id !== PROTOCOL) return [];
  const versions = subjects.flatMap(({ config }) => {
    const value = field.read(config);
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  });
  return [...new Set(versions)].sort().reverse();
}

export function sliceLabel(slice: string) {
  switch (slice) {
    case "any": return "Any mode";
    case "poll": return "Poll";
    case "push": return "Push";
    case "webhook": return "Webhooks";
    default: return slice;
  }
}

export function capabilityResults(
  field: HostConfigFieldDef,
  subjects: readonly HostComparisonSubject[],
  slice?: string,
) {
  const eventsMode = field.id === EVENTS || field.id === "eventsDeliveryModes"
    ? slice || "any"
    : null;
  const reporting =
    field.id === "clientInfo.version" || field.id.startsWith("styles.");
  const byMethod = field.id === EVENTS && eventsMode !== "any";
  const rows = subjects.map((subject) => {
    const value = byMethod ? eventModes(subject.config) : field.read(subject.config);
    if (reporting) {
      const status =
        value === NOT_SUPPORTED
          ? "unsupported"
          : value != null && value !== ""
            ? "supported"
            : "untested";
      return { subject, status } as const;
    }
    if (
      field.id === PROTOCOL ||
      field.id === "eventsDeliveryModes" ||
      byMethod ||
      (field.kind.kind === "mode-set" && slice && slice !== "any")
    ) {
      const status = Array.isArray(value)
        ? (slice && slice !== "any" ? value.includes(slice) : value.length > 0)
          ? "supported"
          : "unsupported"
        : value === NOT_SUPPORTED
          ? "unsupported"
          : "untested";
      return { subject, status } as const;
    }
    return {
      subject,
      status: getCaniuseSupportLevel(field, subject.config),
      evidence: fieldExtensionEvidence(field, subject.config),
    };
  });
  return { rows, reporting, eventsMode };
}

export function capabilityCoverage(
  field: HostConfigFieldDef,
  subjects: readonly HostComparisonSubject[],
  slice?: string,
) {
  const isFrameNesting = field.id === "sandbox.doubleIframed";
  const results = capabilityResults(
    field,
    subjects.filter(({ hostId, config }) =>
      isFrameNesting
        ? (config as HostConfigDtoWithCatalogFacts).rendersMcpApps === true
        : hostId !== BASELINE,
    ),
    slice,
  );
  const { reporting, eventsMode } = results;
  const rows = results.rows.map((row) => ({
    subject: row.subject,
    status: row.status === "neutral" ? ("unsupported" as const) : row.status,
    evidence: "evidence" in row ? row.evidence : null,
  }));
  // Provenance identifies clients we've probed. An individual capability
  // can still have no published result for a client in that cohort. An
  // extension row also counts any client with its own probe result, whatever
  // the catalog provenance of the rest of its profile.
  const probedRows = rows.filter(
    ({ subject, evidence }) =>
      evidence !== null ||
      (subject.config as HostConfigDtoWithCatalogFacts).provenance === "probe",
  );
  const probed = probedRows.length;
  const full = probedRows.filter(({ status }) => status === "supported").length;
  // A documented CLI beta can put a client in Partial support before
  // the first Skills run. It does not supply a published probe result.
  const published = probedRows.filter(
    ({ status, evidence }) =>
      status !== "untested" &&
      (field.id !== extensionFieldId("skills") || evidence !== null),
  ).length;
  return {
    rows,
    messageField: field.id.startsWith("appsCap.messageContent.") ? field.id : undefined,
    isContextDelivery: field.id === "appsCap.contextDelivery",
    isFrameNesting,
    probedRows,
    full,
    probed,
    published,
    unpublished: probed - published,
    protocolVersion: field.id === PROTOCOL ? slice || "" : null,
    /** Results come from per-client extension probe runs, not the catalog. */
    extensionProbe: field.kind.kind === "extension-probe",
    reporting,
    eventsMode,
    score: published ? Math.round((full / probed) * 100) : null,
  };
}

export type CapabilityCoverage = ReturnType<typeof capabilityCoverage>;

export function capabilityClientAction({ reporting, protocolVersion, eventsMode, messageField }: CapabilityCoverage) {
  if (messageField) return "declare this content type";
  if (reporting) return "report a value";
  if (protocolVersion !== null) {
    return protocolVersion ? "support this protocol version" : "list a supported version";
  }
  if (eventsMode) {
    return eventsMode === "any" ? "support at least one delivery mode" : `support ${eventsMode} delivery`;
  }
  return "fully support this capability";
}

export function eventsSupportSummary({ full, probed, eventsMode }: CapabilityCoverage) {
  const mode = eventsMode === "any" ? "at least one delivery mode" : `${eventsMode} delivery`;
  return `${full} of ${probed} probed clients support ${mode}.`;
}

export function caniuseTitle(field: HostConfigFieldDef) {
  if (field.id === PROTOCOL) return "Protocol versions";
  if (field.id === "eventsDeliveryModes") return "Event delivery";
  if (field.id === "capabilities.uiExtension") return "MCP Apps";
  return field.label;
}

export function publicClientIdentity(subject: HostComparisonSubject) {
  const id = subject.hostId.replace(/^preset:/, "");
  const family = id.startsWith("chatgpt")
    ? "chatgpt"
    : id.startsWith("claude-code")
      ? "claude-code"
      : id.startsWith("claude")
        ? "claude"
        : id.startsWith("codex")
          ? "codex"
          : id.startsWith("cursor")
            ? "cursor"
            : id;
  const cli = id.endsWith("-cli") || id === "claude-code" || id === "opencode";
  const desktop = id.includes("-desktop") || id === "goose";
  const mobile = id.endsWith("-ios") || id.endsWith("-android");
  const web =
    !cli &&
    !desktop &&
    !mobile &&
    ["claude", "claude-code", "chatgpt", "codex", "gemini", "mistral"].includes(
      family,
    );
  const ide = ["cursor", "vscode", "cline", "copilot"].includes(id);
  const surface = cli
    ? "CLI"
    : desktop
      ? "Desktop"
      : mobile
        ? "Mobile"
        : web
          ? "Web"
          : ide
            ? "IDE"
            : "Apps & platforms";
  const mode =
    family === "chatgpt"
      ? id.includes("-work")
        ? "Work"
        : "Chat"
      : family === "claude-code"
        ? "Code"
        : family === "claude"
          ? "Chat"
          : "";
  return { surface, family, mode };
}

export function orderPublicClients(subjects: readonly HostComparisonSubject[]) {
  const order = ["Web", "Desktop", "Mobile", "IDE", "CLI", "Apps & platforms"];
  return [...subjects].sort((a, b) => {
    const first = publicClientIdentity(a),
      second = publicClientIdentity(b);
    return (
      order.indexOf(first.surface) - order.indexOf(second.surface) ||
      first.family.localeCompare(second.family) ||
      first.mode.localeCompare(second.mode)
    );
  });
}
