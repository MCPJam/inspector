import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  Bell,
  Check,
  Copy,
  Filter,
  Flag,
  Link2,
  Loader2,
  Moon,
  Share2,
  Sun,
} from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@mcpjam/design-system/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { Textarea } from "@mcpjam/design-system/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@mcpjam/design-system/tooltip";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@mcpjam/design-system/command";
import { useSearchParams } from "react-router";
import { useHost, useHostList } from "@/hooks/useClients";
import { useClaudeCodeHostEnabled } from "@/hooks/useClaudeCodeHostEnabled";
import { useCodexHostEnabled } from "@/hooks/useCodexHostEnabled";
import { useCopilotCliEnabled } from "@/hooks/useCopilotCliEnabled";
import { useCursorHostEnabled } from "@/hooks/useCursorHostEnabled";
import { useOpenCodeHostEnabled } from "@/hooks/useOpenCodeHostEnabled";
import { useWebClientsEnabled } from "@/hooks/useWebClientsEnabled";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import {
  excludedFlagGatedHostIds,
  FLAG_GATED_HOST_IDS,
} from "@/lib/host-compat/feature-visibility";
import { MAIN_PRODUCT_URL } from "@/lib/vanity-landing-hosts";
import { useHostCatalog } from "@/lib/host-compat/use-host-catalog";
import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { clientDisplayName } from "@/lib/client-display-name";
import type {
  HostComparisonSubject,
  HostConfigFieldDef,
} from "@/lib/host-config-field-schema";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import { HostCompareSelector } from "./HostCompareSelector";
import {
  DEFAULT_COMPARE_HOST_IDS,
  parseHostsParam,
  resolveInitialHostCompareSelection,
  toggleHostCompareSelection,
  writeHostCompareSelection,
} from "./host-compare-selection";
import {
  buildPresetCompareEntries,
  demoteMcpjamHosts,
  dropPresetsShadowedByLiveHosts,
  isPresetHostId,
  remapShadowedSelection,
} from "./host-compare-presets";
import { resolveClientDisplayNames } from "@/lib/client-display-name";
import {
  clientCompareFieldsWithData,
  getCaniuseCapabilityBySlug,
  getCaniuseCapabilityForField,
  publicCaniuseFieldsWithData,
  sortCaniusePresetHosts,
} from "./caniuse-capability-catalog";
import { HostConfigComparisonMatrix } from "./host-config-comparison-matrix";
import { HostCapabilityListView } from "./HostCapabilityListView";
import {
  fieldMatchesQuery,
  type SupportFilterMode,
} from "./support-level";
import { groupHostConfigFields } from "@/lib/host-config-field-schema";
import { SearchInput } from "@/components/ui/search-input";
import { useSurfaceAgentBridge } from "@/lib/webmcp/use-surface-agent-bridge";
import { buildHostCompareSnapshot } from "@/lib/webmcp/review-surface-snapshots";
import { updateThemeMode } from "@/lib/theme-utils";
import { cn } from "@/lib/utils";
import { useServerSupportsFeature } from "@/lib/server-capabilities";

type CompareViewMode = "table" | "list";

const HOSTS_QUERY_PARAM = "hosts";
const CAPABILITY_QUERY_PARAM = "capability";
const SEARCH_QUERY_PARAM = "q";
const MOBILE_COMPARE_MEDIA_QUERY = "(max-width: 640px)";
const CANIUSE_ACTION_BUTTON_CLASS =
  "h-8 rounded-full border-border bg-background px-3 text-[12px] font-medium text-foreground hover:border-border hover:bg-muted hover:text-foreground";
const SEARCH_PICKER_HIDDEN_FIELD_IDS = new Set([
  "modelId",
  "systemPrompt",
  "temperature",
]);
function getInitialCompareViewMode(): CompareViewMode {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return "table";
  }
  return window.matchMedia(MOBILE_COMPARE_MEDIA_QUERY).matches
    ? "list"
    : "table";
}

function sameStringArray(a: ReadonlyArray<string>, b: ReadonlyArray<string>) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function normalizeSearchParamValue(value: string): string {
  return value.trim().toLowerCase();
}

function capabilityForSearchQuery(
  query: string,
  fields: ReadonlyArray<HostConfigFieldDef>
) {
  const normalized = normalizeSearchParamValue(query);
  if (!normalized) return null;

  for (const field of fields) {
    const capability = getCaniuseCapabilityForField(field);
    if (!capability) continue;
    const shortFieldId = field.id.replace(/^capabilities\./, "");
    const exactMatches = [
      field.label,
      capability.slug,
      field.id,
      shortFieldId,
    ].map(normalizeSearchParamValue);
    if (exactMatches.includes(normalized)) return capability;
  }

  return null;
}

/** The row a `?capability=` link names, shown alone until the user types. */
export function capabilityFieldIdFromParams(searchParams: URLSearchParams) {
  return getCaniuseCapabilityBySlug(searchParams.get(CAPABILITY_QUERY_PARAM))?.field.id ?? null;
}

export function fieldSearchQueryFromParams(searchParams: URLSearchParams): string {
  const capability = getCaniuseCapabilityBySlug(
    searchParams.get(CAPABILITY_QUERY_PARAM)
  );
  if (capability) return capability.field.label;
  return searchParams.get(SEARCH_QUERY_PARAM) ?? "";
}

function writeFieldSearchParams(
  next: URLSearchParams,
  query: string,
  fields: ReadonlyArray<HostConfigFieldDef>
) {
  const trimmed = query.trim();
  next.delete(CAPABILITY_QUERY_PARAM);
  next.delete(SEARCH_QUERY_PARAM);
  if (!trimmed) return;

  const capability = capabilityForSearchQuery(trimmed, fields);
  if (capability) {
    next.set(CAPABILITY_QUERY_PARAM, capability.slug);
    return;
  }

  next.set(SEARCH_QUERY_PARAM, trimmed);
}

/**
 * Absolute, shareable URL for the current comparison. Unlike the URL the view
 * mirrors into (which drops `hosts=` for the default selection to keep the bar
 * clean), a shared link always pins the exact clients — so it opens the same
 * comparison for the recipient even if the default set changes later.
 */
export function buildShareComparisonUrl(
  hostIds: ReadonlyArray<string>,
  query: string,
  fields: ReadonlyArray<HostConfigFieldDef>,
  preserveQuery: boolean,
  capabilityFieldId: string | null = null
): string {
  const params = new URLSearchParams();
  if (hostIds.length > 0) {
    params.set(HOSTS_QUERY_PARAM, hostIds.join(","));
  }
  // A restored `?capability=` row stays one row for the recipient.
  const restored = fields.find(({ id }) => id === capabilityFieldId);
  const capability = restored ? getCaniuseCapabilityForField(restored) : null;
  if (preserveQuery && capability) {
    params.set(CAPABILITY_QUERY_PARAM, capability.slug);
  } else if (preserveQuery) {
    if (query) params.set(SEARCH_QUERY_PARAM, query);
  } else {
    writeFieldSearchParams(params, query, fields);
  }
  const search = params.toString();
  if (typeof window === "undefined") {
    return search ? `?${search}` : "";
  }
  const { origin, pathname } = window.location;
  return `${origin}${pathname}${search ? `?${search}` : ""}`;
}

interface HostConfigCompareViewProps {
  projectId: string | null;
  isAuthenticated: boolean;
  /**
   * Public caniuse.dev embed mode: compare only static preset host profiles.
   * The full MCPJam app keeps live project hosts available.
   */
  presetOnly?: boolean;
}

/**
 * Top-level container for `/clients/compare`. Loads every host in the
 * project, lets the user pick which ones appear as columns, and renders
 * their hydrated `HostConfigDtoV2` side by side.
 */
export function HostConfigCompareView({
  projectId,
  isAuthenticated,
  presetOnly = false,
}: HostConfigCompareViewProps) {
  const canQueryLiveHosts =
    !presetOnly && isAuthenticated && shouldQueryProjectId(projectId);
  const { hosts: queriedLiveHosts, isLoading: queriedListLoading } =
    useHostList({
      isAuthenticated: canQueryLiveHosts,
      projectId,
    });
  const catalogState = useHostCatalog();
  const compareCatalog = presetOnly
    ? catalogState.catalog ?? bundledHostCompatCatalog()
    : catalogState.catalog;
  const liveHosts = canQueryLiveHosts ? queriedLiveHosts : [];
  const listLoading = canQueryLiveHosts ? queriedListLoading : false;
  const selectionScopeId = presetOnly ? "public" : projectId ?? "";

  // Catalog host profiles (Claude, ChatGPT, Cursor, …) offered as opt-in
  // read-only comparison columns even when the user cannot create them.
  const themeMode = usePreferencesStore((s) => s.themeMode);
  // The report/notify actions store through the server's caniuse relay, which
  // a self-hosted server (no MCPJam service credential) refuses. `null` while
  // unknown keeps them shown.
  const publicSiteRelays = useServerSupportsFeature("public-site-relays");
  const claudeCodeEnabled = useClaudeCodeHostEnabled();
  const codexEnabled = useCodexHostEnabled();
  const copilotCliEnabled = useCopilotCliEnabled();
  const cursorCliEnabled = useCursorHostEnabled();
  const openCodeEnabled = useOpenCodeHostEnabled();
  const webClientsEnabled = useWebClientsEnabled();
  // Claude Code and Codex are always useful as read-only reference data here,
  // like on caniuse.dev. Their creation flags still gate the New Client picker
  // and every mutation path. Other gated hosts keep their existing rollout.
  const excludedPresetTemplateIds = useMemo(() => {
    if (presetOnly) return new Set<string>();
    const excluded = excludedFlagGatedHostIds({
      claudeCode: claudeCodeEnabled,
      codex: codexEnabled,
      copilotCli: copilotCliEnabled === true,
      cursorCli: cursorCliEnabled,
      openCode: openCodeEnabled,
      webClients: webClientsEnabled,
    });
    excluded.delete("claude-code");
    excluded.delete("codex");
    return excluded;
  }, [claudeCodeEnabled, codexEnabled, cursorCliEnabled, copilotCliEnabled, openCodeEnabled, webClientsEnabled, presetOnly]);
  // Public caniuse still displays flag-gated hosts as reference data, but must
  // not offer their verify links because those links auto-create a host, and
  // the app refuses to create one until the rollout flag is on. The flags
  // cannot govern this decision: as the comment above says, they are scoped to
  // @mcpjam.com users and read as off for every anonymous visitor. So the hide
  // is unconditional here — drop an id from `FLAG_GATED_HOST_IDS` when it ships
  // and its verify link comes back with it. Verify links exist only in this
  // mode (`verifyBaseUrl` is undefined otherwise), so no set is needed there.
  const disabledVerifyTemplateIds = presetOnly
    ? FLAG_GATED_HOST_IDS
    : undefined;
  const presets = useMemo(() => {
    if (!compareCatalog) {
      return { hosts: [], subjects: {} as Record<string, HostComparisonSubject> };
    }
    return buildPresetCompareEntries(compareCatalog, {
        excludedTemplateIds: excludedPresetTemplateIds,
    });
  }, [compareCatalog, excludedPresetTemplateIds]);
  const [subjectsByHost, setSubjectsByHost] = useState<
    Record<string, HostComparisonSubject>
  >({});

  // Real created hosts first, then presets — what the selector chips iterate.
  // Presets carry the caniuse order on BOTH surfaces: the ranking is a
  // deliberate reading order, and having the same clients appear in a
  // different sequence on Compare than on caniuse.dev made the two pages hard
  // to read against each other. Live hosts keep their own order, since that
  // one belongs to the user.
  // MCPJam goes last on BOTH surfaces: it is the emulator doing the comparing,
  // so it should not hold one of the leading chip slots. Still present and
  // still selectable — this demotes rather than filters. On caniuse its preset
  // already sorted past the inline limit, but relying on where it happens to
  // land is what let it back in once live hosts joined the list.
  const hosts = useMemo(() => {
    const orderedPresets = sortCaniusePresetHosts(presets.hosts);
    if (presetOnly) return demoteMcpjamHosts(orderedPresets, subjectsByHost);

    // A preset is a read-only stand-in for a client you do NOT have, so drop
    // the ones the user already owns before combining. Without this a project
    // with an MCPJam client showed it twice, same name and logo both times.
    const ordered = demoteMcpjamHosts(
      [
        ...liveHosts,
        ...dropPresetsShadowedByLiveHosts(
          liveHosts,
          orderedPresets,
          subjectsByHost,
        ),
      ],
      subjectsByHost,
    );

    // Number whatever collisions survive. `useHostList` already does this for
    // live hosts, but it cannot see presets, so a live host colliding with a
    // preset by NAME rather than by style used to render as two identical
    // rows. Presets sort last here so the user's own client keeps the
    // unsuffixed name and the stand-in takes the "#2".
    const displayNames = resolveClientDisplayNames(
      ordered.map((host) => ({
        hostId: host.hostId,
        name: host.name,
        createdAt: isPresetHostId(host.hostId)
          ? Number.MAX_SAFE_INTEGER
          : host.createdAt,
      })),
    );
    return ordered.map((host) => ({
      ...host,
      displayName: displayNames.get(host.hostId) ?? host.displayName,
    }));
  }, [liveHosts, presetOnly, presets.hosts, subjectsByHost]);
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedHostIds, setSelectedHostIds] = useState<string[]>([]);
  const [divergingOnly, setDivergingOnly] = useState(false);
  const [supportFilter, setSupportFilter] = useState<SupportFilterMode>("all");
  const [fieldSearchQuery, setFieldSearchQuery] = useState(() =>
    fieldSearchQueryFromParams(searchParams)
  );
  const [capabilityFieldId, setCapabilityFieldId] = useState(() =>
    capabilityFieldIdFromParams(searchParams)
  );
  const fieldSearchQueryRef = useRef(fieldSearchQuery);
  // The URL this view last wrote, so reading it back restores nothing.
  const writtenSearchParamsRef = useRef<string | null>(null);
  const [viewMode, setViewMode] = useState<CompareViewMode>(() =>
    getInitialCompareViewMode()
  );
  const [showDescriptions, setShowDescriptions] = useState(false);
  const viewModeUserSetRef = useRef(false);
  const hasFieldSearchQuery = fieldSearchQuery.trim().length > 0;
  const effectiveSupportFilter = hasFieldSearchQuery ? supportFilter : "all";
  // Tracks whether the initial URL-driven selection has been applied.
  // After the first resolve, subsequent URL changes are ignored — Compare
  // becomes the source of truth and mirrors back into the URL.
  const urlConsumedRef = useRef(false);

  // Real created hosts only — the last-resort fallback inside
  // `resolveInitialHostCompareSelection` if the ChatGPT/Claude presets
  // are ever unavailable. The actual default selection is
  // `DEFAULT_COMPARE_HOST_IDS` (see the ?hosts=-is-default suppression below).
  const liveHostIds = useMemo(
    () => liveHosts.map((host) => host.hostId),
    [liveHosts]
  );
  const presetHostIds = useMemo(
    () => presets.hosts.map((host) => host.hostId),
    [presets.hosts]
  );
  const defaultHostIds = useMemo(
    () => (presetOnly ? presetHostIds : liveHostIds),
    [liveHostIds, presetHostIds, presetOnly]
  );
  // Every selectable id (real + preset). URL / stored selections reconcile
  // against this so a chosen preset column survives a reload.
  const knownHostIds = useMemo(() => hosts.map((host) => host.hostId), [hosts]);
  // A column of "Not yet tested" answers nothing, so both surfaces hide rows
  // no published host has measured. The signed-in matrix adds only the
  // temporarily retained protocol-version row.
  const compareFields = useMemo(
    () =>
      presetOnly
        ? publicCaniuseFieldsWithData(presets.subjects)
        : clientCompareFieldsWithData(presets.subjects),
    [presetOnly, presets.subjects]
  );
  // Base for the per-column "Verify against your server" deep-link. In dev the
  // caniuse surface and the hosted app share an origin, so stay on it (localhost)
  // instead of bouncing to prod; on the prod vanity domain (caniuse.dev) the
  // hosted app is a different origin, so use the absolute product URL.
  const verifyBaseUrl = useMemo(() => {
    if (!presetOnly) return undefined;
    if (import.meta.env.DEV && typeof window !== "undefined") {
      return window.location.origin;
    }
    return MAIN_PRODUCT_URL;
  }, [presetOnly]);

  useEffect(() => {
    // Typing writes the URL too; only a navigation changes the query here.
    const written = writtenSearchParamsRef.current;
    writtenSearchParamsRef.current = null;
    if (searchParams.toString() === written) return;
    const nextQuery = fieldSearchQueryFromParams(searchParams);
    if (nextQuery === fieldSearchQueryRef.current) return;
    fieldSearchQueryRef.current = nextQuery;
    setFieldSearchQuery(nextQuery);
    setCapabilityFieldId(capabilityFieldIdFromParams(searchParams));
  }, [searchParams]);
  const handleFieldSearchQueryChange = useCallback((query: string) => {
    fieldSearchQueryRef.current = query;
    setCapabilityFieldId(null);
    setFieldSearchQuery(query);
  }, []);

  useEffect(() => {
    if (!presetOnly && !projectId) return;
    if (listLoading) return;
    const urlSelection = urlConsumedRef.current
      ? null
      : parseHostsParam(searchParams.get(HOSTS_QUERY_PARAM));
    urlConsumedRef.current = true;
    setSelectedHostIds((previous) => {
      // Point any selected preset at the live host that shadowed it BEFORE
      // reconciling. A dropped preset is no longer selectable, so the default
      // ChatGPT + Claude pair — or a selection stored before the user created
      // the client — would otherwise reconcile the column away entirely.
      // Owning the real client should upgrade that column, not delete it.
      const next = resolveInitialHostCompareSelection({
        projectId: selectionScopeId,
        liveHostIds: defaultHostIds,
        knownHostIds,
        previousSelection: previous,
        urlSelection,
        remapSelection: (ids) =>
          remapShadowedSelection(ids, liveHosts, subjectsByHost),
      });
      return sameStringArray(previous, next) ? previous : next;
    });
  }, [
    defaultHostIds,
    knownHostIds,
    listLoading,
    liveHosts,
    presetOnly,
    projectId,
    searchParams,
    selectionScopeId,
    subjectsByHost,
  ]);

  useEffect(() => {
    if (!presetOnly && !projectId) return;
    if (selectedHostIds.length === 0) return;
    writeHostCompareSelection(selectionScopeId, selectedHostIds);
  }, [presetOnly, projectId, selectionScopeId, selectedHostIds]);

  // Mirror selection/search → URL. Suppress `hosts=` when the selection is the
  // default (ChatGPT + Claude, in that order) so shared links stay clean.
  useEffect(() => {
    if (!presetOnly && !projectId) return;
    if (!urlConsumedRef.current) return;
    if (listLoading) return;
    // Skip while the selection hasn't been resolved yet. The selection
    // effect above sets `urlConsumedRef.current = true` synchronously and
    // queues the parsed-from-URL selection, so this effect runs in the same
    // commit with `selectedHostIds` still empty. Treating that as "default"
    // would delete `?hosts=` before the queued state lands, clobbering the
    // deep link. After resolve, `selectedHostIds` is always ≥ 1 (resolver
    // falls back to the ChatGPT/Claude presets, or live hosts if those
    // are unavailable; `toggleHostCompareSelection` keeps `minSelected=1`),
    // so an empty selection means "not yet resolved."
    if (selectedHostIds.length === 0) return;
    const next = new URLSearchParams(searchParams);
    const isDefault =
      selectedHostIds.length === DEFAULT_COMPARE_HOST_IDS.length &&
      selectedHostIds.every((id, i) => id === DEFAULT_COMPARE_HOST_IDS[i]);
    if (isDefault) {
      next.delete(HOSTS_QUERY_PARAM);
    } else {
      next.set(HOSTS_QUERY_PARAM, selectedHostIds.join(","));
    }

    writeFieldSearchParams(next, fieldSearchQuery, compareFields);
    if (next.toString() === searchParams.toString()) return;
    writtenSearchParamsRef.current = next.toString();
    setSearchParams(next, { replace: true });
  }, [
    compareFields,
    fieldSearchQuery,
    selectedHostIds,
    listLoading,
    presetOnly,
    projectId,
    searchParams,
    setSearchParams,
  ]);

  const reportSubject = useCallback(
    (hostId: string, subject: HostComparisonSubject) => {
      setSubjectsByHost((prev) => {
        const existing = prev[hostId];
        if (
          existing &&
          existing.config === subject.config &&
          existing.hostName === subject.hostName
        ) {
          return prev;
        }
        return { ...prev, [hostId]: subject };
      });
    },
    []
  );

  useEffect(() => {
    if (listLoading) return;
    const live = new Set(liveHostIds);
    setSubjectsByHost((prev) => {
      let mutated = false;
      const next: typeof prev = {};
      for (const [id, subject] of Object.entries(prev)) {
        if (live.has(id)) next[id] = subject;
        else mutated = true;
      }
      return mutated ? next : prev;
    });
  }, [liveHostIds, listLoading]);

  const selectedHostIdSet = useMemo(
    () => new Set(selectedHostIds),
    [selectedHostIds]
  );

  // Preset subjects are static and available immediately; fetched real-host
  // subjects (keyed by Convex id, no prefix collision) layer on top.
  const allSubjects = useMemo(
    () => ({ ...presets.subjects, ...subjectsByHost }),
    [presets.subjects, subjectsByHost]
  );

  const orderedSubjects = useMemo(() => {
    return selectedHostIds
      .map((hostId) => allSubjects[hostId])
      .filter(
        (subject): subject is HostComparisonSubject => subject !== undefined
      );
  }, [selectedHostIds, allSubjects]);

  const loadedSelectedCount = orderedSubjects.length;
  const totalSelectedCount = selectedHostIds.length;
  const allSelectedLoaded =
    !listLoading && loadedSelectedCount === totalSelectedCount;

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const media = window.matchMedia(MOBILE_COMPARE_MEDIA_QUERY);
    const syncModeToViewport = () => {
      if (viewModeUserSetRef.current) return;
      setViewMode(media.matches ? "list" : "table");
    };

    syncModeToViewport();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", syncModeToViewport);
      return () => media.removeEventListener("change", syncModeToViewport);
    }

    media.addListener(syncModeToViewport);
    return () => media.removeListener(syncModeToViewport);
  }, []);

  const handleToggleHost = useCallback((hostId: string) => {
    setSelectedHostIds((previous) =>
      toggleHostCompareSelection(previous, hostId)
    );
  }, []);

  const handleViewModeChange = useCallback((mode: CompareViewMode) => {
    viewModeUserSetRef.current = true;
    if (mode === "list") setShowDescriptions(false);
    setViewMode(mode);
  }, []);

  const handleShowDescriptionsChange = useCallback((enabled: boolean) => {
    setShowDescriptions(enabled);
    if (enabled) {
      viewModeUserSetRef.current = true;
      setViewMode("table");
    }
  }, []);

  const handleResetCompareView = useCallback(() => {
    fieldSearchQueryRef.current = "";
    setCapabilityFieldId(null);
    setFieldSearchQuery("");
    setSupportFilter("all");
  }, []);

  useEffect(() => {
    if (hasFieldSearchQuery || supportFilter === "all") return;
    setSupportFilter("all");
  }, [hasFieldSearchQuery, supportFilter]);

  // Agent bridge: SNAPSHOT-ONLY (no tools). Compare is a read-only review
  // screen (agentTools kind "none") the agent may OBSERVE: which hosts are
  // being compared and which capability rows the matrix shows. Must run before
  // the early return below (rules of hooks). Redacted STATE only — host names
  // and capability LABELS, never a host's resolved config.
  useSurfaceAgentBridge({
    surfaceId: "host-compare",
    snapshot: () => {
      // List EVERY selected host (not only hydrated `orderedSubjects`), so the
      // snapshot names the hosts in the selector throughout loading. Prefer the
      // resolved subject name, else the known-host name, else null (loading).
      const subjectNameById = new Map(
        orderedSubjects.map((s) => [s.hostId, s.hostName] as const),
      );
      const hostNameById = new Map(
        hosts.map((h) => [h.hostId, clientDisplayName(h)] as const),
      );
      return buildHostCompareSnapshot({
        totalSelectableHosts: knownHostIds.length,
        selectedHosts: selectedHostIds.map((hostId) => ({
          hostId,
          hostName: subjectNameById.get(hostId) ?? hostNameById.get(hostId) ?? null,
        })),
        capabilityFields: compareFields,
        viewMode,
        searchQuery: fieldSearchQuery,
        supportFilter: effectiveSupportFilter,
        divergingOnly,
        loadedSelectedCount,
        totalSelectedCount,
      });
    },
  });

  if (!presetOnly && !projectId) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Sign in to compare your clients.
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col bg-background",
        presetOnly && "min-w-0 overflow-hidden"
      )}
    >
      {selectedHostIds.map((hostId) => {
        // Only real hosts hydrate over the wire — preset subjects are already
        // in `presets.subjects`, so a preset id finds no `liveHosts` row and
        // mounts no fetcher (and fires no Convex query against a synthetic id).
        const host = liveHosts.find((entry) => entry.hostId === hostId);
        if (!host) return null;
        return (
          <HostConfigFetcher
            key={host.hostId}
            hostId={host.hostId}
            hostName={clientDisplayName(host)}
            hostConfigId={host.hostConfigId}
            isAuthenticated={isAuthenticated}
            onLoaded={reportSubject}
          />
        );
      })}

      {/* Flex column: the matrix card below sizes itself with `flex-1` to
          whatever height is actually left below the search + selector rows,
          rather than guessing at a fixed viewport fraction. Still scrolls, so
          a short viewport (or list view) just overflows this div instead. */}
      <div
        className={cn(
          presetOnly
            ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-3 pb-3 pt-1 sm:px-4 sm:pb-4 sm:pt-2 md:px-6 md:pb-6 md:pt-2"
            : "flex min-h-0 flex-1 flex-col overflow-auto p-4 md:p-8"
        )}
      >
        {listLoading ? (
          <LoadingState label="Loading hosts…" />
        ) : hosts.length === 0 ? (
          <div className="rounded-xl border border-border bg-card p-10 text-center">
            <p className="text-sm text-muted-foreground">
              {presetOnly
                ? "No hosts are available in the live catalog."
                : "No hosts yet. Create one from the Host tab to populate the comparison."}
            </p>
          </div>
        ) : (
          <>
            <CompareSearchBar
              query={fieldSearchQuery}
              onQueryChange={handleFieldSearchQueryChange}
              fields={compareFields}
              mobileOptimized={presetOnly}
              onReset={handleResetCompareView}
              actions={
                presetOnly ? (
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    {publicSiteRelays !== false && (
                      <>
                        <ReportInconsistencyDialog />
                        <NotifyButton />
                      </>
                    )}
                    <ShareComparisonDialog
                      selectedHostIds={selectedHostIds}
                      searchQuery={fieldSearchQuery}
                      fields={compareFields}
                    />
                    <ThemeToggleButton />
                  </div>
                ) : undefined
              }
            />

            <HostCompareSelector
              hosts={hosts}
              selectedHostIds={selectedHostIds}
              subjectsByHost={allSubjects}
              onToggleHost={handleToggleHost}
              viewMode={viewMode}
              onViewModeChange={handleViewModeChange}
              filters={
                presetOnly ? (
                  <SupportFilterFunnel
                    supportFilter={supportFilter}
                    onSupportFilterChange={setSupportFilter}
                    disabled={!hasFieldSearchQuery}
                  />
                ) : undefined
              }
              divergingOnly={divergingOnly}
              onDivergingOnlyChange={setDivergingOnly}
              showDescriptions={showDescriptions}
              onShowDescriptionsChange={handleShowDescriptionsChange}
              descriptionsDisabled={viewMode === "list"}
              disabled={listLoading}
              themeMode={themeMode}
              mobileOptimized={presetOnly}
            />

            {totalSelectedCount === 0 ? (
              <div className="rounded-xl border border-border bg-card p-10 text-center">
                <p className="text-sm text-muted-foreground">
                  Select at least one client above to compare.
                </p>
              </div>
            ) : (
              <>
                {!allSelectedLoaded && (
                  <div className="mb-3 flex items-center gap-2 text-[11px] text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Loading {loadedSelectedCount} / {totalSelectedCount} client
                    configs…
                  </div>
                )}
                {viewMode === "table" ? (
                  // Table only: this div (not the matrix) claims the height
                  // left below the search/selector rows via flex-1, and the
                  // matrix caps itself at it with max-h-full instead of
                  // force-filling it. Wrapping list view too would give the
                  // grid a definite height it overflows, and the container's
                  // bottom padding stops clearing the last card.
                  <div
                    className={cn(
                      "min-h-0 flex-1",
                      presetOnly && "min-h-[240px] sm:min-h-0"
                    )}
                  >
                    <HostConfigComparisonMatrix
                      subjects={orderedSubjects}
                      fields={compareFields}
                      divergingOnly={divergingOnly}
                      supportFilter={effectiveSupportFilter}
                      searchQuery={fieldSearchQuery}
                      capabilityFieldId={capabilityFieldId}
                      showDescriptions={showDescriptions}
                      themeMode={themeMode}
                      mobileOptimized={presetOnly}
                      onRemoveHost={
                        selectedHostIdSet.size > 1 ? handleToggleHost : undefined
                      }
                      verifyBaseUrl={verifyBaseUrl}
                      disabledVerifyTemplateIds={disabledVerifyTemplateIds}
                    />
                  </div>
                ) : (
                  <HostCapabilityListView
                    subjects={orderedSubjects}
                    fields={compareFields}
                    divergingOnly={divergingOnly}
                    supportFilter={effectiveSupportFilter}
                    searchQuery={fieldSearchQuery}
                    capabilityFieldId={capabilityFieldId}
                    themeMode={themeMode}
                    mobileOptimized={presetOnly}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ThemeToggleButton() {
  const themeMode = usePreferencesStore((s) => s.themeMode);
  const setThemeMode = usePreferencesStore((s) => s.setThemeMode);
  const nextThemeMode = themeMode === "dark" ? "light" : "dark";
  const label = `Switch to ${nextThemeMode} mode`;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={label}
      title={label}
      className={cn("gap-1.5", CANIUSE_ACTION_BUTTON_CLASS)}
      onClick={() => {
        updateThemeMode(nextThemeMode);
        setThemeMode(nextThemeMode);
      }}
    >
      {themeMode === "dark" ? (
        <Sun className="size-3.5" />
      ) : (
        <Moon className="size-3.5" />
      )}
      <span>Theme</span>
    </Button>
  );
}

export function NotifyButton({ footer = false }: { footer?: boolean }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<
    "idle" | "submitting" | "succeeded" | "error"
  >("idle");
  const trimmedEmail = email.trim();

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) return;
    setEmail("");
    setStatus("idle");
  }, []);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (status === "submitting") return;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        setStatus("error");
        return;
      }
      setStatus("submitting");
      try {
        const response = await fetch("/api/web/caniuse/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: trimmedEmail }),
        });
        if (!response.ok) throw new Error("Subscribe failed");
        setStatus("succeeded");
      } catch {
        setStatus("error");
      }
    },
    [status, trimmedEmail]
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Button
        type="button"
        variant={footer ? "link" : "outline"}
        size="sm"
        aria-label="Notify me of client changes"
        title="Notify me of client changes"
        className={footer ? "h-9 px-0 text-muted-foreground" : cn("gap-1.5", CANIUSE_ACTION_BUTTON_CLASS)}
        onClick={() => setOpen(true)}
      >
        {!footer && <Bell className="size-3.5" />}
        <span>{footer ? "Notify Me" : "Notify"}</span>
      </Button>
      <DialogContent className={cn("sm:max-w-[420px]", footer && "dark caniuse-dialog border-0 text-foreground")}>
        {status === "succeeded" ? (
          <>
            <DialogHeader>
              <DialogTitle>You&apos;re on the list.</DialogTitle>
              <DialogDescription>
                We&apos;ll email you when hosts change.
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2 text-sm font-medium text-emerald-600 dark:text-emerald-400">
              <Check className="size-4 shrink-0" />
              Saved.
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3" noValidate>
            <DialogHeader>
              <DialogTitle>Stay up to date</DialogTitle>
              <DialogDescription>
                Get an email when a host adds or changes a capability.
              </DialogDescription>
            </DialogHeader>
            <div>
              <input
                type="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (status === "error") setStatus("idle");
                }}
                placeholder="you@company.com"
                aria-label="Email"
                autoFocus
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              />
              {status === "error" ? (
                <p className="mt-1 text-[11px] text-destructive">
                  Enter a valid email address.
                </p>
              ) : null}
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={status === "submitting"}
            >
              {status === "submitting" ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Sending
                </>
              ) : (
                "Notify me"
              )}
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ReportInconsistencyDialog({ footer = false }: { footer?: boolean }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<
    "idle" | "submitting" | "succeeded" | "error"
  >("idle");

  const trimmedMessage = message.trim();

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) return;
    setMessage("");
    setStatus("idle");
  }, []);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!trimmedMessage || status === "submitting") return;

      setStatus("submitting");
      try {
        const response = await fetch("/api/web/caniuse/report-inconsistency", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: trimmedMessage }),
        });
        if (!response.ok) throw new Error("Report failed");
        setStatus("succeeded");
      } catch {
        setStatus("error");
      }
    },
    [status, trimmedMessage]
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Button
        type="button"
        variant={footer ? "link" : "outline"}
        size="sm"
        aria-label="Report inconsistency"
        title="Report inconsistency"
        className={footer ? "h-9 px-0 text-muted-foreground" : cn("gap-1.5", CANIUSE_ACTION_BUTTON_CLASS)}
        onClick={() => setOpen(true)}
      >
        {!footer && <Flag className="size-3.5" />}
        <span>Report</span>
      </Button>
      <DialogContent className={cn("sm:max-w-[440px]", footer && "dark caniuse-dialog border-0 text-foreground")}>
        {status === "succeeded" ? (
          <>
            <DialogHeader>
              <DialogTitle>Thanks for the heads up.</DialogTitle>
              <DialogDescription>
                We&apos;ve notified the MCPJam team.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" onClick={() => handleOpenChange(false)}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={handleSubmit} className={footer ? "space-y-5" : "space-y-4"}>
            <DialogHeader>
              <DialogTitle>Report inconsistency</DialogTitle>
              <DialogDescription className={footer ? "sr-only" : undefined}>
                Tell us what looks inconsistent.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <label
                htmlFor="caniuse-report-message"
                className="text-sm font-medium text-foreground"
              >
                What looks inconsistent?
              </label>
              <Textarea
                id="caniuse-report-message"
                value={message}
                onChange={(event) => {
                  setMessage(event.target.value);
                  if (status === "error") setStatus("idle");
                }}
                placeholder="Example: Claude supports this, but the table says it doesn't."
                className="min-h-[120px] resize-none"
                autoFocus
              />
              {status === "error" ? (
                <p className="text-[12px] text-destructive">
                  Couldn&apos;t send report. Please try again.
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
                disabled={status === "submitting"}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!trimmedMessage || status === "submitting"}
              >
                {status === "submitting" ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Sending
                  </>
                ) : (
                  "Send report"
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function HostConfigFetcher({
  hostId,
  hostName,
  hostConfigId,
  isAuthenticated,
  onLoaded,
}: {
  hostId: string;
  hostName: string;
  hostConfigId: string;
  isAuthenticated: boolean;
  onLoaded: (hostId: string, subject: HostComparisonSubject) => void;
}) {
  const { host } = useHost({ isAuthenticated, hostId });

  useEffect(() => {
    // Only publish on success. `useHost` returns null for both "loading" and
    // "not found"; calling onLoaded(null) during loading would wipe the cached
    // subject when a host is deselected then re-selected. Dead-host removal is
    // handled by the liveHostIds cleanup effect above.
    if (!host) return;
    onLoaded(hostId, {
      hostId,
      hostName,
      hostStyle: host.config.hostStyle,
      configHashShort: hostConfigId.slice(-6),
      config: host.config,
    });
  }, [host, hostId, hostName, hostConfigId, onLoaded]);

  return null;
}

/** caniuse-style "Can I use ___" search header + view toggle. */
const SUPPORT_FILTER_OPTIONS: ReadonlyArray<{
  value: SupportFilterMode;
  label: string;
}> = [
  { value: "all", label: "All fields" },
  { value: "missing", label: "Missing" },
  { value: "partial", label: "Partial" },
  { value: "supported", label: "Full" },
];

function SupportFilterFunnel({
  supportFilter,
  onSupportFilterChange,
  disabled = false,
}: {
  supportFilter: SupportFilterMode;
  onSupportFilterChange: (mode: SupportFilterMode) => void;
  disabled?: boolean;
}) {
  const active = !disabled && supportFilter !== "all";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Filter fields by support level"
          disabled={disabled}
          title={disabled ? "Search first to filter" : undefined}
          className={cn(
            "inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-muted-foreground",
            active && "text-primary hover:text-primary"
          )}
        >
          <Filter className="size-[18px]" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 p-1">
        <div className="px-2 pb-1 pt-1.5 text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground/70">
          Show
        </div>
        {SUPPORT_FILTER_OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option.value}
            data-testid={`support-filter-${option.value}`}
            disabled={disabled}
            onClick={() => {
              if (!disabled) onSupportFilterChange(option.value);
            }}
            className="h-8 gap-2 rounded-md px-2 text-[12.5px]"
          >
            {option.label}
            {supportFilter === option.value ? (
              <Check className="ml-auto size-3.5 text-primary" />
            ) : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CompareSearchBar({
  query,
  onQueryChange,
  fields,
  mobileOptimized = false,
  onReset,
  actions,
}: {
  query: string;
  onQueryChange: (q: string) => void;
  fields: ReadonlyArray<HostConfigFieldDef>;
  mobileOptimized?: boolean;
  onReset?: () => void;
  /** Utility actions rendered at the trailing edge of the search row. */
  actions?: ReactNode;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const searchAnchorRef = useRef<HTMLDivElement | null>(null);
  const themeMode = usePreferencesStore((s) => s.themeMode);
  const mcpJamLogoSrc =
    themeMode === "dark" ? "/mcp_jam_dark.png" : "/mcp_jam_light.png";
  const fieldGroups = useMemo(
    () =>
      groupHostConfigFields(
        fields.filter((field) => !SEARCH_PICKER_HIDDEN_FIELD_IDS.has(field.id))
      ),
    [fields]
  );
  const filteredFieldGroups = useMemo(() => {
    const loweredQuery = query.trim().toLowerCase();
    return fieldGroups
      .map((group) => ({
        ...group,
        subsections: group.subsections
          .map((subsection) => ({
            ...subsection,
            fields: subsection.fields.filter((field) =>
              fieldMatchesQuery(field, loweredQuery)
            ),
          }))
          .filter((subsection) => subsection.fields.length > 0),
      }))
      .filter((group) => group.subsections.length > 0);
  }, [fieldGroups, query]);

  const handleSelectField = useCallback(
    (field: HostConfigFieldDef) => {
      onQueryChange(field.label);
      setPickerOpen(false);
    },
    [onQueryChange]
  );

  const handleResetClick = useCallback(() => {
    setPickerOpen(false);
    onReset?.();
  }, [onReset]);

  const canResetSearch = query.trim().length > 0;
  const canIUseLabelClass = mobileOptimized
    ? "shrink-0 cursor-pointer rounded-md border-0 bg-transparent p-0 text-[24px] font-semibold leading-none tracking-normal text-foreground transition-opacity hover:opacity-80 disabled:cursor-default disabled:opacity-100 disabled:hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    : "shrink-0 cursor-pointer rounded-md border-0 bg-transparent p-0 text-[15px] font-medium tracking-tight text-foreground transition-opacity hover:opacity-80 disabled:cursor-default disabled:opacity-100 disabled:hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

  const keepPickerOpenForSearchAnchor = useCallback(
    (event: CustomEvent<{ originalEvent?: Event }>) => {
      const target = (event.detail.originalEvent?.target ??
        event.target) as Node | null;
      if (target && searchAnchorRef.current?.contains(target)) {
        event.preventDefault();
      }
    },
    []
  );

  const searchRow = (
    <>
      {onReset ? (
        <button
          type="button"
          className={canIUseLabelClass}
          aria-label="Show all clients and capabilities"
          disabled={!canResetSearch}
          title={canResetSearch ? "Show all clients and capabilities" : undefined}
          onClick={handleResetClick}
        >
          Can I use…
        </button>
      ) : (
        <span className={canIUseLabelClass}>
          Can I use…
        </span>
      )}
      <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
        <PopoverAnchor asChild>
          <div
            ref={searchAnchorRef}
            className={cn(
              mobileOptimized
                ? "order-last w-full basis-full sm:order-none sm:min-w-[96px] sm:max-w-[420px] sm:flex-1 sm:basis-auto"
                : "order-last w-full sm:order-none sm:w-auto sm:min-w-[240px] sm:flex-1"
            )}
          >
            {mobileOptimized ? (
              <input
                value={query}
                onChange={(event) => {
                  onQueryChange(event.target.value);
                  setPickerOpen(true);
                }}
                onFocus={() => setPickerOpen(true)}
                placeholder="Search capabilities, fields, descriptions…"
                aria-label="Search client config fields"
                type="search"
                autoComplete="off"
                spellCheck={false}
                className="h-10 w-full border-0 border-b border-dotted border-muted-foreground/60 bg-transparent px-0 text-center text-sm text-foreground outline-none placeholder:text-center placeholder:text-muted-foreground/60 focus:border-foreground focus:ring-0 [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
              />
            ) : (
              <SearchInput
                value={query}
                onValueChange={(next) => {
                  onQueryChange(next);
                  setPickerOpen(true);
                }}
                onFocus={() => setPickerOpen(true)}
                placeholder="Search capabilities, fields, descriptions…"
                aria-label="Search client config fields"
                className="w-full"
              />
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          className="w-[var(--radix-popover-trigger-width)] p-0"
          onFocusOutside={keepPickerOpenForSearchAnchor}
          onInteractOutside={keepPickerOpenForSearchAnchor}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <Command shouldFilter={false}>
            <CommandList className="max-h-[320px]">
              <CommandEmpty>No matching fields.</CommandEmpty>
              {filteredFieldGroups.map((group) => (
                <CommandGroup
                  key={group.section.id}
                  heading={group.section.label}
                >
                  {group.subsections.map((subsection) =>
                    subsection.fields.map((field) => (
                      <CommandItem
                        key={field.id}
                        value={`${field.label} ${field.id} ${field.path} ${
                          field.subsection
                        } ${field.description ?? ""}`}
                        onSelect={() => handleSelectField(field)}
                        className="items-start py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-[13px] font-medium">
                              {field.label}
                            </span>
                            <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {subsection.label}
                            </span>
                          </div>
                          {field.description ? (
                            <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-muted-foreground">
                              {field.description}
                            </p>
                          ) : null}
                        </div>
                      </CommandItem>
                    ))
                  )}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {mobileOptimized && (
        <span className="inline-flex shrink-0 items-center gap-2">
          <span
            aria-label="Search MCP client capabilities across default clients"
            tabIndex={0}
            title="Search MCP client capabilities across default clients"
            className="text-[24px] font-semibold leading-none text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            ?
          </span>
        </span>
      )}
    </>
  );

  return (
    <div
      className={cn(
        "mb-4 flex flex-wrap items-center gap-3",
        mobileOptimized && "@container min-w-0 items-center gap-2"
      )}
    >
      {mobileOptimized ? (
        <div className="flex basis-full flex-col items-center gap-2 pb-2 pt-1 @min-[900px]:grid @min-[900px]:grid-cols-[auto_minmax(0,1fr)_auto] @min-[900px]:items-center @min-[900px]:gap-4">
          <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-2 sm:flex-nowrap @min-[900px]:col-start-2">
            {searchRow}
          </div>
          {actions ? (
            <div className="flex items-center justify-center gap-1.5 @min-[900px]:col-start-1 @min-[900px]:row-start-1 @min-[900px]:justify-self-start">
              {actions}
            </div>
          ) : null}
          <a
            href={MAIN_PRODUCT_URL}
            className="inline-flex min-w-0 shrink-0 items-center gap-1.5 text-[11px] leading-none text-muted-foreground transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 @min-[900px]:col-start-3 @min-[900px]:row-start-1 @min-[900px]:justify-self-end"
            aria-label="Open MCPJam"
          >
            <span>Brought to you by</span>
            <img src={mcpJamLogoSrc} alt="MCPJam" className="h-3.5 w-auto" />
          </a>
        </div>
      ) : (
        searchRow
      )}
    </div>
  );
}

export function ShareComparisonDialog({
  selectedHostIds,
  searchQuery,
  fields,
  preserveQuery = false,
  capabilityFieldId = null,
  copyOnShare = false,
  iconOnly = false,
}: {
  selectedHostIds: ReadonlyArray<string>;
  searchQuery: string;
  fields: ReadonlyArray<HostConfigFieldDef>;
  preserveQuery?: boolean;
  capabilityFieldId?: string | null;
  copyOnShare?: boolean;
  iconOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);

  const shareUrl = useMemo(
    () =>
      buildShareComparisonUrl(
        selectedHostIds,
        searchQuery,
        fields,
        preserveQuery,
        capabilityFieldId
      ),
    [selectedHostIds, searchQuery, fields, preserveQuery, capabilityFieldId]
  );

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      // The modal still shows a selectable URL when the browser blocks clipboard access.
      console.debug("Comparison link clipboard write failed");
      if (copyOnShare) setOpen(true);
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }, [copyOnShare, shareUrl]);

  const trigger = (
      <Button
        type="button"
        variant="outline"
        size={iconOnly ? "icon" : "sm"}
        aria-label={copyOnShare ? "Copy comparison link" : "Share"}
        title={copyOnShare ? undefined : "Share"}
        onClick={() => (copyOnShare ? void handleCopy() : setOpen(true))}
        className={cn(
          "gap-1.5",
          CANIUSE_ACTION_BUTTON_CLASS,
          iconOnly && "size-8 px-0",
        )}
      >
        {copyOnShare && copied ? (
          <Check className="size-3.5" />
        ) : copyOnShare ? (
          <Link2 className="size-3.5" />
        ) : (
          <Share2 className="size-3.5" />
        )}
        <span aria-live="polite" className={iconOnly ? "sr-only" : undefined}>
          {copyOnShare && copied ? "Link copied" : iconOnly ? "" : "Share"}
        </span>
      </Button>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {copyOnShare ? (
        <Tooltip open={!open && (copied || tooltipOpen)} onOpenChange={setTooltipOpen}>
          <TooltipTrigger asChild>{trigger}</TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} variant="muted" className="dark">
            {copied ? "Link copied" : "Copy a link to this exact comparison"}
          </TooltipContent>
        </Tooltip>
      ) : trigger}
      <DialogContent className={cn("sm:max-w-[460px]", copyOnShare && "dark caniuse-dialog border-0 text-foreground")}>
        <DialogHeader>
          <DialogTitle>Share this comparison</DialogTitle>
          <DialogDescription>
            Anyone with this link will see the same comparison you&apos;re
            looking at.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={shareUrl}
              onFocus={(event) => event.currentTarget.select()}
              aria-label="Shareable link"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 font-mono text-[11.5px] text-muted-foreground"
            />
            <Button type="button" onClick={handleCopy} className="gap-2">
              {copied ? (
                <>
                  <Check className="size-4" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="size-4" />
                  Copy
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LoadingState({ label }: { label: string }) {
  return (
    <div className="flex h-full min-h-[200px] items-center justify-center text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
      {label}
    </div>
  );
}
