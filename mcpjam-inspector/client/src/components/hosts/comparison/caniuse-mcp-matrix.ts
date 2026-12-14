import type { HostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { buildPresetCompareEntries } from "@/components/hosts/comparison/host-compare-presets";
import {
  type CaniuseCapability,
  CANIUSE_EXTENSIONS,
  buildCaniuseCapabilityPath,
  getCaniuseCapabilityForField,
  publicCaniuseFieldsWithData,
} from "@/components/hosts/comparison/caniuse-capability-catalog";
import {
  caniuseTitle,
  capabilityCoverage,
  capabilitySlices,
} from "@/components/hosts/comparison/caniuse-coverage";
import { getCapabilityCaveats } from "@/components/hosts/comparison/support-level";
import {
  NOT_SUPPORTED,
  type HostComparisonSubject,
  type HostConfigDtoWithCatalogFacts,
} from "@/lib/host-config-field-schema";
import { WEB_CLIENT_TEMPLATE_IDS } from "@/shared/web-clients";

const site = "https://caniuse.dev";

/**
 * Catalog rows that aren't a client to build for: MCPJam itself, and the
 * templates its web-client runs use. Those two name the same products as the
 * probed `claude` and `chatgpt` rows but were never probed.
 */
const INTERNAL_CLIENT_IDS: ReadonlySet<string> = new Set([
  "mcpjam",
  ...Object.values(WEB_CLIENT_TEMPLATE_IDS),
]);

/** The caller named something the catalog doesn't have. */
export class CaniuseInputError extends Error {
  override name = "CaniuseInputError";
}

export function createCaniuseQueries(catalog: HostCompatCatalog) {
  const { subjects } = buildPresetCompareEntries(catalog);
  const capabilities = [
    ...publicCaniuseFieldsWithData(subjects).flatMap((field) => {
      const entry = getCaniuseCapabilityForField(field);
      return entry ? [entry] : [];
    }),
    ...CANIUSE_EXTENSIONS,
  ];
  const clients = Object.values(subjects).filter(
    (subject) => !INTERNAL_CLIENT_IDS.has(clientId(subject)),
  );
  const matrix = { subjects: clients, capabilities };
  return {
    listClients: () => listClients(matrix),
    searchCapabilities: (input: SearchInput) =>
      searchCapabilities(matrix, input),
    getSupport: (input: SupportInput) => getSupport(matrix, input),
  };
}

type Matrix = {
  subjects: HostComparisonSubject[];
  capabilities: CaniuseCapability[];
};
type SearchInput = { query?: string; offset?: number; limit?: number };
type SupportInput = { capability: string; clients?: string[]; slice?: string };

function describe({ slug, field }: CaniuseCapability) {
  return {
    slug,
    title: caniuseTitle(field),
    section: field.subsection ?? field.section,
    description: field.description,
    url: site + buildCaniuseCapabilityPath(slug),
  };
}

function searchCapabilities(
  matrix: Matrix,
  { query = "", offset = 0, limit = 20 }: SearchInput,
) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = matrix.capabilities.map(describe).filter((capability) => {
    const text = [
      capability.slug,
      capability.title,
      capability.section,
      capability.description,
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return {
    total: matches.length,
    capabilities: matches.slice(offset, offset + limit),
    nextOffset: offset + limit < matches.length ? offset + limit : null,
  };
}

function clientId(subject: HostComparisonSubject) {
  return subject.hostId.slice("preset:".length);
}

function listClients(matrix: Matrix) {
  return {
    clients: matrix.subjects.map((subject) => ({
      id: clientId(subject),
      name: subject.hostName,
    })),
  };
}

function getSupport(
  matrix: Matrix,
  { capability, clients, slice }: SupportInput,
) {
  const entry = matrix.capabilities.find(({ slug }) => slug === capability);
  if (!entry)
    throw new CaniuseInputError(
      `Couldn't find a capability named "${capability}". Search the capability list to find the right name.`,
    );
  const { field } = entry;
  const availableSlices = capabilitySlices(field, matrix.subjects);
  if (slice !== undefined && !availableSlices.includes(slice)) {
    throw new CaniuseInputError(
      availableSlices.length
        ? `Choose one of these options for ${capability}: ${availableSlices.join(", ")}.`
        : `Look up ${capability} without a version or mode filter.`,
    );
  }

  const byId = new Map(
    matrix.subjects.map((subject) => [clientId(subject), subject]),
  );
  const subjects = clients
    ? [...new Set(clients)].map((id) => {
        const subject = byId.get(id);
        if (!subject)
          throw new CaniuseInputError(
            `Couldn't find a client named "${id}". Check the client list for the exact name.`,
          );
        return subject;
      })
    : matrix.subjects;
  const description = describe(entry);
  if (slice) description.url += "?slice=" + encodeURIComponent(slice);
  if (field.kind.kind === "model-visibility") {
    return {
      capability: { ...description, measurement: "model visibility evidence" },
      slice: null,
      availableSlices,
      clients: subjects.map((subject) => {
        const { modelVisibility = [] } = subject.config as HostConfigDtoWithCatalogFacts;
        return {
          id: clientId(subject),
          name: subject.hostName,
          status: modelVisibility.length ? "observed" : "untested",
          observations: modelVisibility,
        };
      }),
    };
  }
  const { rows, reporting } = capabilityCoverage(field, subjects, slice);
  return {
    capability: {
      ...description,
      measurement: reporting ? "reported value" : "feature support",
    },
    slice: slice ?? null,
    availableSlices,
    clients: rows.map(({ subject, status, evidence }) => {
      const value = field.read(subject.config);
      const isProbe = field.kind.kind === "extension-probe";
      const { provenance } = subject.config as HostConfigDtoWithCatalogFacts;
      return {
        id: clientId(subject),
        name: subject.hostName,
        // A real extension probe can establish support independently of the profile defaults.
        status:
          provenance === "assumed" && !evidence
            ? "untested"
            : status,
        profileProvenance: provenance,
        profileVerifiedAt: subject.verifiedAt
          ? new Date(subject.verifiedAt).toISOString()
          : null,
        ...(isProbe
          ? { probe: evidence }
          : {
              value:
                value === NOT_SUPPORTED || value === undefined ? null : value,
              notes: getCapabilityCaveats(field, subject.config),
            }),
      };
    }),
  };
}
