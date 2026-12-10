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

const site = "https://caniuse.dev";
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
    (subject) => subject.hostId !== "preset:mcpjam",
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
    throw new Error(
      `Unknown public capability "${capability}". Use search_capabilities to find its slug.`,
    );
  const { field } = entry;
  const availableSlices = capabilitySlices(field, matrix.subjects);
  if (slice !== undefined && !availableSlices.includes(slice)) {
    throw new Error(
      `Invalid slice for ${capability}. Available slices: ${JSON.stringify(availableSlices)}.`,
    );
  }

  const byId = new Map(
    matrix.subjects.map((subject) => [clientId(subject), subject]),
  );
  const subjects = clients
    ? [...new Set(clients)].map((id) => {
        const subject = byId.get(id);
        if (!subject)
          throw new Error(
            `Unknown client "${id}". Use list_clients for exact IDs.`,
          );
        return subject;
      })
    : matrix.subjects;
  const { rows, reporting } = capabilityCoverage(field, subjects, slice);
  const description = describe(entry);
  if (slice) description.url += "?slice=" + encodeURIComponent(slice);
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
      return {
        id: clientId(subject),
        name: subject.hostName,
        status,
        profileProvenance: (subject.config as HostConfigDtoWithCatalogFacts)
          .provenance,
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
