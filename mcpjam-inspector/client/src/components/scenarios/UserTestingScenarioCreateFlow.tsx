import { useEffect, useMemo, useRef, useState } from "react";
import { useConvexAuth } from "convex/react";
import { ChevronDown, ChevronLeft, Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { Switch } from "@mcpjam/design-system/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { EnvironmentComposer } from "@/components/environment-composer/environment-composer";
import { ProgressStepper } from "@/components/shared/progress-stepper";
import { RequiredMark } from "@/components/shared/required-mark";
import { ScenarioTaskListEditor } from "@/components/scenarios/ScenarioTaskListEditor";
import {
  emptyComposerState,
  emptyEnvironmentStack,
  isComposeMode,
  type EnvironmentComposerState,
} from "@/components/environment-composer/environment-stack";
import { useComposerResolver } from "@/components/environment-composer/use-composer-resolver";
import { useComputersEnabled } from "@/hooks/useComputersEnabled";
import { useHostList, type HostListItem } from "@/hooks/useClients";
import { useWebClientsEnabled } from "@/hooks/useWebClientsEnabled";
import { pickableHosts } from "@/lib/web-accounts/clients";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { useProjectEnvironmentsEnabled } from "@/hooks/useProjectEnvironmentsEnabled";
import { useProjectMembers } from "@/hooks/useProjects";
import { convexErrMessage } from "@/lib/convex-error";
import { saveEnvironmentDraftSeed } from "@/lib/environment-draft-seed";
import { useEffectiveSharePolicy } from "@/hooks/useOrgSharePolicy";
import {
  applyShareCeilingToScenarioOptions,
  clampScenarioAccessPreset,
  SCENARIO_ACCESS_OPTIONS as ACCESS_OPTIONS,
  settingsFromScenarioAccessPreset,
  type ScenarioAccessPreset,
} from "@/lib/scenario-access-presets";
import {
  emptyScenarioTaskDraft,
  scenarioTasksFromDrafts,
  type ScenarioTaskDraft,
} from "@/lib/scenario-tasks";
import {
  useScenarioList,
  type ScenarioListItem,
  type ScenarioMode,
} from "@/hooks/useScenarios";
import type {
  ScenarioPerTurnFeedbackStyle,
  ScenarioTaskItem,
} from "@/types/chatUi";
import { useGuestSharingSignUp } from "@/hooks/useGuestSharingSignUp";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/** Rating widget styles, in the frame's order and wording. */
const RATING_STYLE_OPTIONS: ReadonlyArray<{
  value: ScenarioPerTurnFeedbackStyle;
  label: string;
}> = [
  { value: "stars", label: "1-5 Star Ratings" },
  { value: "thumbs", label: "Thumbs-Up/Down Ratings" },
];

const CREATE_STEPS = [
  { id: "study", label: "Set up study" },
  { id: "tasks", label: "Create tasks" },
] as const;

type CreateStep = (typeof CREATE_STEPS)[number]["id"];

/**
 * How the backend compares study names: trimmed, case-insensitive. Mirrors
 * `findScenarioNamed` in mcpjam-backend `convex/scenarios.ts` — a check here
 * that is stricter or looser than that one either nags about a name the
 * backend would take or waves through one it will refuse.
 */
function normalizeStudyName(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/**
 * The names a new study cannot take, normalized.
 *
 * Only environment-backed rows, because that is what the backend's uniqueness
 * check reads: a legacy host-backed scenario does not reserve its name.
 */
export function takenStudyNames(
  scenarios: ReadonlyArray<Pick<ScenarioListItem, "name" | "environmentId">>,
): Set<string> {
  const taken = new Set<string>();
  for (const row of scenarios) {
    if (!row.environmentId) continue;
    taken.add(normalizeStudyName(row.name));
  }
  return taken;
}

const STUDY_N_PATTERN = /^study\s+(\d+)$/i;

/**
 * The name a new study is suggested: "Study N", one past the highest N the
 * project already uses.
 *
 * Not the client's name. Names are unique per project, so suggesting the
 * client meant the SECOND study on a client arrived pre-refused — the creator
 * learned it only after writing the task list and pressing Create. Counting
 * past the highest N (rather than filling the lowest gap) keeps the numbers
 * reading as "the next one", even after an old study is deleted.
 */
export function nextStudyName(
  scenarios: ReadonlyArray<Pick<ScenarioListItem, "name">>,
): string {
  // Every row, not only the ones that reserve a name: counting past a
  // host-backed "Study 4" costs nothing, and it means the answer is free by
  // construction — the pattern accepts exactly what `normalizeStudyName`
  // folds (surrounding space, case), so no "Study N" above the highest can
  // be taken. An N past MAX_SAFE_INTEGER is skipped: `N + 1` would round
  // back to N there, and the suggestion would be a name already in use.
  let highest = 0;
  for (const row of scenarios) {
    const match = STUDY_N_PATTERN.exec(row.name.trim());
    if (!match) continue;
    const n = Number(match[1]);
    if (n < Number.MAX_SAFE_INTEGER) highest = Math.max(highest, n);
  }
  return `Study ${highest + 1}`;
}

/**
 * The client a project gets by default, when nobody has picked one.
 *
 * **Clients that can actually RUN come first.** A composed setup with no
 * server group inherits the client's own servers, so defaulting to a client
 * with none produces an environment that resolves to zero servers — the
 * backend's `ENV_NO_SERVERS` — and a study whose link never opens for anyone.
 * A default that walks the creator into that is worse than no default, so
 * `serverCount > 0` is the first filter.
 *
 * Within the runnable ones: MCPJam's own client first — the one host every
 * project is guaranteed to be able to run — then the most recently touched,
 * which is the closest thing to "the one you used last" without adding a
 * second store to keep in sync.
 *
 * When NO client has servers, this still returns one (so the name and the
 * strip are filled) and the screen's server gate explains what is missing.
 * Returns `null` only for a project with no clients at all.
 */
export function pickDefaultCreateClient(
  hosts: readonly HostListItem[],
): HostListItem | null {
  if (hosts.length === 0) return null;
  const runnable = hosts.filter((host) => (host.serverCount ?? 0) > 0);
  const pool = runnable.length > 0 ? runnable : hosts;
  const mcpjam = pool.find((host) => host.hostStyle === "mcpjam");
  if (mcpjam) return mcpjam;
  return pool.reduce((latest, host) =>
    host.updatedAt > latest.updatedAt ? host : latest,
  );
}

/**
 * Whether this setup will resolve to at least one server — `null` while the
 * answer is genuinely unknown.
 *
 * The reason this check exists at all: an environment with no servers is
 * refused at LAUNCH, not at publish. So a study could be created, get a share
 * link, and only then turn out to be unopenable — the creator finds out from
 * "This scenario can't be opened right now", and a tester from "This link
 * isn't available right now". Neither message says what to do about it.
 *
 * Both modes reduce to the same question, because an environment with no
 * server group of its own inherits its client's server picks:
 *  - a server GROUP is attached ⇒ it has servers by construction;
 *  - otherwise it is the client's own `serverCount`.
 *
 * `null` (not `false`) while the host list is still loading, or when the
 * picked client is not in it: an unknown answer must not render as a problem.
 */
export function composedSetupHasServers(args: {
  serverAttachmentId: string | null;
  hostId: string | null | undefined;
  hosts: readonly HostListItem[];
  hostsLoading: boolean;
}): boolean | null {
  if (args.serverAttachmentId) return true;
  if (!args.hostId) return null;
  if (args.hostsLoading) return null;
  const host = args.hosts.find((h) => h.hostId === args.hostId);
  if (!host) return null;
  return (host.serverCount ?? 0) > 0;
}

/**
 * Whether a failed publish is "that study name is taken".
 *
 * The backend answers with `{code: 'CONFLICT', field: 'name'}` so a client can
 * put the message where the problem is instead of in a toast the reader then
 * has to act on from memory. Matched on the STRUCTURE, not the copy: the
 * sentence is the backend's to word, and a client that greps it breaks the
 * next time someone improves it.
 */
export function isStudyNameTakenError(error: unknown): boolean {
  const data =
    error && typeof error === "object" && "data" in error
      ? (error as { data?: unknown }).data
      : undefined;
  if (!data || typeof data !== "object") return false;
  const shape = data as { code?: unknown; field?: unknown };
  return shape.code === "CONFLICT" && shape.field === "name";
}

/**
 * `/user-testing/new` — create a scenario by publishing an ENVIRONMENT behind
 * a share link, in TWO steps: **Study**, then an optional **Tasks** list.
 *
 * An environment already names the whole execution context a tester will meet:
 * the client, its servers, its skills, its sandbox image. So step 1 asks for
 * the things the environment does NOT carry — what to call the scenario, who
 * may open it, whether testers rate each turn — and nothing else. The version
 * this replaces asked for a server and a client template and quietly minted a
 * host, which is why every project accumulated "scenarios" nobody made.
 *
 * **Step 1 arrives already answered (BB-176).** Research watched someone stall
 * on naming a study and again on an empty client picker — "People block when
 * you're making them name things", "Here you don't have a default client
 * picked", "Don't put that in my way". So a client is preselected, the name is
 * suggested as the project's next free "Study N", and Continue carries the
 * screen the moment it settles. A cleared name is not a wall either: Save
 * falls back to the suggestion.
 *
 * **A taken name is said while typing, not at Create.** Names are unique per
 * project, and the backend's refusal only arrives after step 2 — so the
 * project's study list is checked as the creator types, and Continue will not
 * carry a name it already knows is taken. The backend's refusal stays the
 * backstop for a name taken in the meantime.
 *
 * **Step 2 is a LIST, not a wizard.** It authors the "what to try" checklist a
 * tester sees in their own header. Empty is fine and common — a study whose
 * testers can just chat needs no tasks, and Create study is the way past it.
 *
 * **It never creates a NAMED environment.** Picking a saved one is the ordinary
 * path, and "New environment" hands off to the Environments editor with the
 * typed name seeded. What it also does is compose one on the spot: pick a client
 * and the shared slots, and Save resolves that into an unnamed,
 * content-addressed row. That is what makes "publish this same setup but on a
 * different client" a one-click change instead of a trip to /environments to
 * curate a second row.
 *
 * **This is the ONLY create flow, flag or no flag.** `EnvironmentComposer`
 * gates only its saved-environment picker on `project-environments-enabled`;
 * the client and server-group pills render either way, which is what Swarms has
 * always shown a flag-off project. So flag-off this screen asks for a client
 * and an optional server group and composes an ad-hoc row from them — the same
 * thing the flow it replaces did, except that one hard-coded exactly one server
 * and left the result uneditable forever.
 *
 * Composing needs the backend's `ensureAdhocEnvironments`, and flag-off that is
 * not a new requirement: `hosts.createHost({owner: 'user_testing'})` — the
 * legacy flow's only write — has called `ensureOneAdhocEnvironment` internally
 * since the day scenarios became environment-backed, and the client-callable
 * mutation shipped BEFORE it. A deployment that can serve the flow this
 * replaces can serve this one. That is why there is no legacy fallback here.
 *
 * The strip is always offered for the same reason. Only RESOLVING a composed
 * setup needs the ad-hoc backend, and that is checked when Save uses it: hiding
 * the control instead would be indistinguishable from the feature not existing.
 *
 * **Nothing is written until Create study.** Every choice on both steps is
 * local state — Continue only moves the stepper — and the writes happen once,
 * at the end. Leaving from either step leaves nothing behind.
 *
 * **The environment is REQUIRED, and Continue says so ON PRESS.** A scenario is
 * a link handed to a person, and without an environment there is nothing behind
 * that link — the tester is the one who finds out. The button is therefore
 * live, not disabled: pressing it is how someone asks "am I done?", and a
 * button that cannot be pressed answers nothing. The press validates and names
 * what is missing — no client, or a client with no servers — and only then
 * moves the stepper. Nothing is nagged before the ask, which is the half a
 * permanently-inert button got wrong: it read as "I can create a scenario
 * without an environment", which is how this was reported. Marked labels still
 * carry the requirement ahead of the press, and `ScenarioShareSection` holds
 * the other end — a scenario whose environment stops resolving issues no
 * tester link.
 */
interface UserTestingScenarioCreateFlowProps {
  projectId: string;
  onCancel: () => void;
  /**
   * Navigates to the Environments editor with `name` pre-seeded. Only offered
   * behind `project-environments-enabled` — flag-off the route guard bounces
   * that navigation, so the handoff would be a link to nowhere.
   */
  onCreateEnvironment: () => void;
  /**
   * The primary write path: publishes the environment, applying the name and
   * access mode in the same mutation so the scenario is never briefly live in
   * a mode nobody asked for. Resolves to the new scenario's id, plus whether
   * this call actually created it.
   *
   * `created: false` means the backend refused: publishing is idempotent per
   * environment, so this setup already has a study and none was made. The
   * caller must NOT navigate in that case — this screen reports it and the
   * creator stays on their draft.
   */
  onCreateScenario: (draft: {
    environmentId: string;
    name: string;
    mode: ScenarioMode;
  }) => Promise<{ scenarioId: string; created: boolean }>;
  /**
   * Applies the ratings choice and the task list to the study just created.
   *
   * A SECOND write, unlike name and access: `publishEnvironmentScenario` takes
   * no `chatUi`, so setting these in the same transaction would mean a backend
   * change in the other repo. ONE second write rather than one per surface —
   * both are `chatUi` patches, so a single `updateScenario` gives them a
   * single failure mode instead of a half-configured study whose two halves
   * failed independently.
   *
   * Two writes are safe here in a way they would not be for access: an
   * unrated, task-less study exposes nothing and costs nothing, and the link
   * has not been handed out yet. A failure is reported without discarding the
   * study, which exists either way.
   */
  onApplyStudySurfaces: (
    scenarioId: string,
    surfaces: {
      perTurnFeedback: {
        enabled: boolean;
        style: ScenarioPerTurnFeedbackStyle;
      };
      tasks: { items: ScenarioTaskItem[] };
    },
  ) => Promise<void>;
}

export function UserTestingScenarioCreateFlow({
  projectId,
  onCancel,
  onCreateEnvironment,
  onCreateScenario,
  onApplyStudySurfaces,
}: UserTestingScenarioCreateFlowProps) {
  const computersEnabled = useComputersEnabled();
  const environmentsEnabled = useProjectEnvironmentsEnabled();
  const environments = useProjectEnvironments(projectId);
  // A Cursor client can't run in User Testing; it is refused as it's composed.
  const resolveComposerTargets = useComposerResolver(projectId, {
    refuseOrgKeyClients: true,
  });
  // Also what the default client pick reads. `useConvexAuth` rather than a
  // prop, like `ClientsPill` right below in the same strip.
  const { isAuthenticated } = useConvexAuth();
  const { hosts: listedHosts, isLoading: hostsLoading } = useHostList({
    isAuthenticated,
    projectId,
  });
  const webClientsEnabled = useWebClientsEnabled();
  const hosts = useMemo(
    () => pickableHosts(listedHosts, webClientsEnabled),
    [listedHosts, webClientsEnabled],
  );
  const { policy: effectiveSharePolicy } = useEffectiveSharePolicy(projectId);
  /**
   * Publishing a study is PROJECT-ADMIN gated on the backend — a study is
   * shared mutable execution config and a spend surface, so
   * `scenarios:publishEnvironmentScenario` refuses anyone below
   * `canManageProjectMembers`. `canManageMembers` resolves to that SAME
   * authority, so asking here means an editor is told on the step that holds
   * the choices instead of at the last click, with a task list they then have
   * to retype somewhere else.
   *
   * Fails closed while the query is in flight, and `roleLoading` keeps that
   * window out of the copy: showing the refusal before the role is known
   * would tell an admin they are not one for as long as the round trip takes.
   */
  const { canManageMembers: canPublish, isLoading: roleLoading } =
    useProjectMembers({ isAuthenticated, projectId });
  // The same subscription the User Testing list holds, so this costs no extra
  // round trip. What the suggested name counts past and what a typed name is
  // checked against.
  const { scenarios, isLoading: scenariosLoading } = useScenarioList({
    isAuthenticated,
    projectId,
  });
  const [step, setStep] = useState<CreateStep>("study");
  const [target, setTarget] =
    useState<EnvironmentComposerState>(emptyComposerState);
  const environmentId = target.environmentIds[0] ?? null;
  const [name, setName] = useState("");
  // Default to the least-exposed option: a scenario that reaches further than
  // its author expected is the failure that costs something.
  const [accessPreset, setAccessPreset] =
    useState<ScenarioAccessPreset>("invited_only");
  const accessCeiling = effectiveSharePolicy?.maxShareMode;
  const accessOptions = useMemo(
    () => applyShareCeilingToScenarioOptions(ACCESS_OPTIONS, accessCeiling),
    [accessCeiling],
  );

  useEffect(() => {
    setAccessPreset((prev) => clampScenarioAccessPreset(prev, accessCeiling));
  }, [accessCeiling]);
  /**
   * Per-turn ratings, on by default to match the frame.
   *
   * Safe as a default in a way the access mode is not: it changes what testers
   * are ASKED, not who can open the study or whose credits pay for it, and the
   * creator is looking at the switch when they press Create. The style default
   * mirrors the backend normalizer, where an absent style reads as stars.
   */
  const [perTurnRatings, setPerTurnRatings] = useState(true);
  const [ratingStyle, setRatingStyle] =
    useState<ScenarioPerTurnFeedbackStyle>("stars");
  /**
   * Step 2's rows. Seeded with one empty row so the step opens as a list you
   * add to rather than a blank panel with a button — and an untouched empty
   * row still persists nothing, because `scenarioTasksFromDrafts` drops it.
   */
  const [taskDrafts, setTaskDrafts] = useState<ScenarioTaskDraft[]>(() => [
    emptyScenarioTaskDraft(),
  ]);
  const [isSaving, setIsSaving] = useState(false);
  // Synchronous guard: a double-click must not publish twice before React
  // commits `isSaving`.
  const savingRef = useRef(false);
  // Once the user types a name, stop tracking the suggestion — but a name they
  // never touched should keep following it as the study list loads.
  const userEditedNameRef = useRef(false);
  // The suggested name is real text, not a placeholder, so the first focus
  // selects it: typing then REPLACES the suggestion instead of appending to
  // it, which is what made the old prefill read as junk the user had to
  // delete before they could write their own name.
  const nameSelectedOnceRef = useRef(false);
  // The default client is applied ONCE. Re-applying it would fight a creator
  // who deliberately cleared the pick.
  const defaultClientAppliedRef = useRef(false);

  const liveEnvironments = (environments ?? []).filter(
    (env) => !env.archivedAt,
  );
  const selected = liveEnvironments.find(
    (env) => env.environmentId === environmentId,
  );
  const composing = isComposeMode(target);

  /**
   * What the name field is prefilled with, and what Save falls back to.
   *
   * The project's next "Study N" rather than the pick's name: names are unique
   * per project, so a name derived from the client was taken from the second
   * study on that client onward. Reads the list as "none yet" while it loads,
   * and the effect below moves an untouched field once it arrives.
   */
  const takenNames = useMemo(
    () => takenStudyNames(scenarios ?? []),
    [scenarios],
  );
  const suggestedName = useMemo(
    () => nextStudyName(scenarios ?? []),
    [scenarios],
  );

  useEffect(() => {
    if (userEditedNameRef.current) return;
    setName(suggestedName);
  }, [suggestedName]);

  /**
   * Preselect a client so step 1 is answered on arrival.
   *
   * Gated on the host list having SETTLED (`isLoading`), not merely being
   * empty: mid-load the list reads as empty, and defaulting off that would
   * pick nothing and then never try again.
   */
  useEffect(() => {
    if (defaultClientAppliedRef.current) return;
    if (hostsLoading) return;
    if (target.environmentIds.length > 0) return;
    if (target.stack.hostIds.length > 0) return;
    const client = pickDefaultCreateClient(hosts);
    if (!client) {
      // No clients to default to. Mark it done anyway — a project that gains
      // one later must not have it silently injected under a creator who is
      // already mid-form.
      defaultClientAppliedRef.current = true;
      return;
    }
    defaultClientAppliedRef.current = true;
    setTarget({
      environmentIds: [],
      stack: { ...emptyEnvironmentStack(), hostIds: [client.hostId] },
      customized: false,
    });
  }, [hosts, hostsLoading, target.environmentIds.length, target.stack.hostIds]);

  // A composed setup has no row yet — the client pick IS the target.
  const hasTarget = composing
    ? target.stack.hostIds.length > 0
    : Boolean(environmentId);
  // Gated on the environment list having SETTLED: the resolver reuses a
  // matching NAMED environment, and against an empty live list it would find
  // none and mint an unnamed twin of one that already exists.
  //
  // `undefined` also covers a query that is skipped or failed, not just one in
  // flight, so the reason is stated below rather than leaving a dead button.
  const environmentsSettled = environments !== undefined;

  /**
   * Whether this setup can resolve to any servers. See
   * `composedSetupHasServers` for why publish has to ask.
   *
   * A picked saved environment is read the same way as a composed one: its
   * `serverAttachmentId`, else its own client's server picks.
   */
  const setupHasServers = composedSetupHasServers({
    serverAttachmentId: composing
      ? target.stack.serverAttachmentId
      : (selected?.serverAttachmentId ?? null),
    hostId: composing ? target.stack.hostIds[0] : selected?.hostId,
    hosts,
    hostsLoading,
  });

  // The PUBLISH gate — step 2's Create study button. Step 1's Continue no
  // longer reads it: it validates on press and names what is missing
  // (`continueBlocker` below). Both ask the same questions; only Create is
  // allowed to answer them by refusing the click, because past it there is
  // a link in someone's hands.
  //
  // Deliberately NOT gated on the name. A prefilled suggestion plus a
  // fallback means "empty" is a state the creator can pass through, not a
  // wall they have to satisfy first (BB-176).
  //
  // It IS gated on servers, because that is not a preference — it is the
  // difference between a study that opens and one that cannot. `null` (still
  // unknown) does not block: the check exists to stop a knowably-broken
  // publish, not to gate the screen on a query.
  //
  // `hostsLoading` is part of the gate, not just of `setupHasServers`: while
  // the client list is in flight the server question answers `null`, and
  // `!== false` would let a fast creator publish straight through the window
  // this check exists to close. Blocking on `=== true` instead would be
  // wrong in the other direction — a saved environment backed by a private
  // scenario host is filtered out of the list and answers `null` forever, so
  // requiring a positive answer would permanently refuse a legitimate study.
  const canAdvance =
    environmentsSettled &&
    !hostsLoading &&
    !roleLoading &&
    canPublish &&
    hasTarget &&
    setupHasServers !== false &&
    !isSaving;

  /**
   * The name the backend refused as already taken.
   *
   * Held rather than only toasted: the fix is one field away, and a message
   * that names the problem should sit next to the input that carries it.
   * Cleared by typing, so it cannot outlive the name it was about.
   */
  const [nameTaken, setNameTaken] = useState<string | null>(null);
  /**
   * The name Save would publish under: the typed one, or the suggestion when
   * the field was emptied. What the live taken-name check reads, so an empty
   * field is judged by the name it will actually send.
   */
  const effectiveName = name.trim() || suggestedName;
  /**
   * The name to report as taken, if any: the backend's refusal, or — ahead of
   * it — a match against the project's study list, so the creator hears it
   * while typing instead of after writing the task list.
   */
  const takenName =
    nameTaken ??
    (takenNames.has(normalizeStudyName(effectiveName)) ? effectiveName : null);

  /**
   * What Continue would refuse over, or `null` when it would carry.
   *
   * Read live rather than frozen at press time, so fixing the problem clears
   * the message the moment it is fixed rather than leaving an error standing
   * over a form that no longer has one.
   */
  const continueBlocker:
    "loading" | "permission" | "client" | "servers" | "name" | null =
    // The study list too: until it answers, a taken name reads as free, and
    // Continue would carry it to a step with no name field on it.
    !environmentsSettled || hostsLoading || roleLoading || scenariosLoading
      ? "loading"
      : // Ranked above the two choices, because it is not one: telling an
        // editor to pick a client first would send them to fix something that
        // was never the reason this screen cannot finish.
        !canPublish
        ? "permission"
        : !hasTarget
          ? "client"
          : setupHasServers === false
            ? "servers"
            : // Already on screen under the field — the press just refuses to
              // carry a name Create would bounce straight back here.
              takenName
              ? "name"
              : null;
  /**
   * Whether to say, on sight, that this account cannot publish here.
   *
   * Unlike the client and server messages this is NOT press-triggered. Those
   * name a choice the creator can still make on this screen, so they wait
   * until Continue asks the question. This one names something no control
   * here can change, and a creator who fills in a whole study before learning
   * that is a creator whose work we wasted.
   */
  const publishForbidden = !roleLoading && !canPublish;
  /**
   * Whether Continue has been pressed on a setup it could not carry.
   *
   * The button itself is never disabled: pressing the thing that moves on is
   * how someone asks whether they are done, and finding out THERE what is
   * missing beats scanning a form for whatever keeps a grey button grey.
   */
  const [continueAttempted, setContinueAttempted] = useState(false);
  const showClientError = continueAttempted && continueBlocker === "client";
  const showServersError = continueAttempted && continueBlocker === "servers";

  const handleContinue = () => {
    setContinueAttempted(true);
    // "loading" is not the creator's mistake and is never dressed as one — the
    // loading line under the strip already says it. The press is still
    // remembered, so an answer arriving a moment later lands on the right
    // message instead of on silence.
    if (continueBlocker) return;
    setStep("tasks");
  };

  const handleTargetChange = (next: EnvironmentComposerState) => {
    // A pick of their own settles the question the default was answering.
    defaultClientAppliedRef.current = true;
    // The name no longer follows the pick: "Study N" does not depend on it.
    setTarget(next);
  };

  const handleCreateEnvironment = () => {
    // Carry a name the creator TYPED across, so the round trip doesn't cost
    // it. The untouched suggestion ("Study 3") names a study, not an
    // environment, so it stays behind. The Environments route consumes this
    // seed into its create form.
    const typed = userEditedNameRef.current ? name.trim() : "";
    saveEnvironmentDraftSeed(projectId, {
      ...(typed ? { name: typed } : {}),
      hostId: null,
      serverAttachmentId: null,
      skillSelection: null,
    });
    onCreateEnvironment();
  };

  const { handleGuestSharingError, guestSharingPrompt } = useGuestSharingSignUp();

  const handleSave = async () => {
    if (!hasTarget || savingRef.current) return;
    // The list can learn of a taken name after Continue (another member's
    // study, published meanwhile). Send the creator back to the field now
    // rather than after a write the backend will refuse.
    if (takenNames.has(normalizeStudyName(effectiveName))) {
      setStep("study");
      setName(effectiveName);
      userEditedNameRef.current = true;
      return;
    }
    // Never an empty name in the database: the field is allowed to be empty,
    // the study is not — `effectiveName` falls back to the suggestion.
    savingRef.current = true;
    setIsSaving(true);
    try {
      // A composed setup becomes a real row first — publish takes an id, and a
      // scenario has to keep resolving long after this screen is gone.
      const resolved = composing
        ? (
            await resolveComposerTargets({
              state: target,
              liveEnvironments,
              max: 1,
            })
          ).environmentIds[0]
        : environmentId;
      if (!resolved) throw new Error("Could not resolve this setup.");

      const { scenarioId, created } = await onCreateScenario({
        environmentId: resolved,
        name: effectiveName,
        mode: settingsFromScenarioAccessPreset(accessPreset).mode,
      });

      // Nothing was created. On a CURRENT backend this cannot happen — a
      // setup may back as many studies as you like, and the only refusal is a
      // taken name (handled in the catch below). Against an older deployment
      // publishing is still idempotent per environment, and the two repos ship
      // separately, so this stays: reporting someone else's study as the one
      // just created is the bug this whole path exists to stop.
      if (!created) {
        toast.error(
          "This client and server already have a study on this deployment. Change the setup, or open the existing study from User Testing.",
        );
        savingRef.current = false;
        setIsSaving(false);
        return;
      }

      // Past the refusal above, so this is always a study THIS call created —
      // which is the only one whose ratings and task list are ours to write.
      let surfacesFailed = false;
      try {
        await onApplyStudySurfaces(scenarioId, {
          perTurnFeedback: {
            enabled: perTurnRatings,
            style: ratingStyle,
          },
          tasks: { items: scenarioTasksFromDrafts(taskDrafts) },
        });
      } catch {
        // The study exists; only its chatUi settings did not land. Say which
        // half failed and where to fix it, rather than reporting a failed
        // creation the user can see succeeded.
        surfacesFailed = true;
        toast.error(
          "Study created, but its ratings and task list didn't save. Set them from the study's settings.",
        );
      }

      // The error above already opens with "Study created" — pairing it with a
      // bare success toast makes the screen say two things about one outcome
      // and reads like one of them is stale.
      if (!surfacesFailed) {
        toast.success("Study created");
      }
    } catch (err) {
      if (handleGuestSharingError(err)) {
        savingRef.current = false;
        setIsSaving(false);
        return;
      }
      // A taken name is not a failure to report and walk away from — it is one
      // input to change. The message goes ON the field, the draft stays whole,
      // and the step with the field is the one we land on: refusing from step 2
      // while the name lives on step 1 would be a correction nobody can reach.
      if (isStudyNameTakenError(err)) {
        setNameTaken(effectiveName);
        setStep("study");
        // Put the refused name IN the field. An empty field publishes under the
        // placeholder, and quoting that name back at a blank input leaves
        // nothing to correct — pressing Create again would send the same name
        // and fail the same way. Where the field already held it this only
        // trims, which is what was submitted anyway.
        setName(effectiveName);
        userEditedNameRef.current = true;
        savingRef.current = false;
        setIsSaving(false);
        return;
      }
      // Otherwise surface the backend's copy verbatim: publishing is
      // project-admin gated, and "you need admin" is a different problem than
      // "it failed". `ComposerResolveError` is an Error too, and its message
      // already tells a user on an older backend to pick a saved environment
      // instead.
      //
      // Through `convexErrMessage`, NOT `err.message`. A production Convex
      // deployment redacts the message of EVERY throw, `ConvexError`
      // included, to "[Request ID: …] Server Error"; only `err.data` crosses.
      // Reading `.message` here printed that banner over a refusal that had
      // said exactly what was wrong ("requires project admin"), so the one
      // person who could act on it — the creator — was the only one who never
      // saw it.
      toast.error(convexErrMessage(err, "Failed to create the study"));
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const accessLabel = accessOptions.find((o) => o.value === accessPreset);
  const accessCeilingNote = accessOptions.find(
    (option) => option.disabled,
  )?.disabledReason;

  const activeStepIndex = step === "study" ? 0 : 1;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      {guestSharingPrompt}
      <div className="mx-auto w-full max-w-2xl px-6 py-6 sm:px-8">
        <button
          type="button"
          onClick={onCancel}
          data-testid="user-testing-create-back"
          className={cn(
            "inline-flex items-center gap-1 rounded-sm text-sm font-medium text-primary",
            "hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          {/* Same chevron, same size as the Swarms create flow's back link:
              two sibling flows reached the same way should not disagree
              about which glyph means "back". */}
          <ChevronLeft className="size-3.5" />
          User Testing
        </button>

        {/* Swarm's stepper, not a second implementation of one: the two create
            flows are reached the same way and must not disagree about what
            "you are here" looks like. Step 1 is offered as a way back only
            from step 2, and never mid-save. */}
        <ProgressStepper
          className="mt-6"
          steps={CREATE_STEPS}
          activeIndex={activeStepIndex}
          onStepSelect={(index) => {
            if (isSaving) return;
            if (index === 0) setStep("study");
          }}
          isStepSelectable={(index) =>
            index === 0 && step === "tasks" && !isSaving
          }
          ariaLabel="New study progress"
          testId="user-testing-create-progress"
        />

        {step === "study" ? (
          <>
            <h1 className="mt-3 text-2xl font-semibold tracking-[-0.02em] text-foreground">
              Create a new study
            </h1>
            <p className="mt-1.5 text-sm font-medium leading-relaxed text-foreground">
              Users try your server in ChatGPT, Claude, or another client. You
              read what happened.
            </p>
            {publishForbidden ? (
              <p
                className="mt-3 text-sm text-destructive"
                role="alert"
                data-testid="user-testing-create-admin-required"
              >
                Creating a study needs project admin. Ask an admin of this
                project to create it, or to give you that role.
              </p>
            ) : null}

            <div className="mt-6 space-y-5">
              <div className="space-y-2">
                {/* NOT marked required, and no `aria-required`. The frame
                    draws an asterisk here, but this field accepts empty and
                    falls back to the suggestion — announcing a requirement
                    that is not enforced is a contradiction a screen reader
                    hears and a sighted user does not. */}
                <Label htmlFor="user-testing-create-name">Study name</Label>
                <Input
                  id="user-testing-create-name"
                  data-testid="user-testing-create-name"
                  value={name}
                  disabled={isSaving}
                  placeholder={suggestedName}
                  aria-invalid={takenName ? true : undefined}
                  aria-describedby={
                    takenName ? "user-testing-create-name-taken" : undefined
                  }
                  onFocus={(e) => {
                    // Only the FIRST focus, and only a name they have not
                    // touched: selecting text under someone who came back to
                    // fix a typo would delete their work on the next keypress.
                    if (nameSelectedOnceRef.current) return;
                    nameSelectedOnceRef.current = true;
                    if (userEditedNameRef.current) return;
                    if (!e.currentTarget.value) return;
                    e.currentTarget.select();
                  }}
                  onChange={(e) => {
                    userEditedNameRef.current = true;
                    setNameTaken(null);
                    setName(e.target.value);
                  }}
                />
                {takenName ? (
                  <p
                    className="text-xs text-destructive"
                    id="user-testing-create-name-taken"
                    role="alert"
                    data-testid="user-testing-create-name-taken"
                  >
                    A study named &ldquo;{takenName}&rdquo; already exists in
                    this project. Give this one a different name.
                  </p>
                ) : null}
              </div>

              <div className="space-y-2">
                {/* Names the CHOICE, not the storage layer, and reads the same
                    flag-on and flag-off (BB-176). "Environment" flag-on
                    pointed at a picker that flag-off is not there, and made
                    one control read as two different things. */}
                <Label>
                  Choose the client and servers your users will interact with
                  <RequiredMark />
                </Label>
                {/* No empty state any more: a project with zero environments is not
                    a dead end, because the strip can build the one this scenario
                    needs. The handoff below still covers curating a named one. */}
                <EnvironmentComposer
                  projectId={projectId}
                  environments={liveEnvironments}
                  value={target}
                  onChange={handleTargetChange}
                  maxTargets={1}
                  disabled={isSaving}
                  testIdPrefix="user-testing-create"
                />
                {environmentsEnabled ? (
                  <button
                    type="button"
                    onClick={handleCreateEnvironment}
                    data-testid="user-testing-create-new-environment"
                    className="text-xs text-primary hover:underline"
                  >
                    None of these fit. Build a new environment
                  </button>
                ) : null}
                {/* Why Continue did not carry, said where the choice is made
                    and only once it has been asked for. `role="alert"` because
                    it arrives in response to a press: a sighted user watches it
                    land, and a screen reader user is told.

                    Flag-on and flag-off say the SAME thing. The composer shows
                    client pills either way, so "a client" is what is missing on
                    both; a saved environment is one way to supply it, not a
                    second thing to ask for.

                    Names the missing thing rather than the fix: two errors, one
                    shape, so a creator reads which of the two required choices
                    is outstanding and not a pair of instructions to follow. */}
                {showClientError ? (
                  <p
                    className="text-xs text-destructive"
                    role="alert"
                    data-testid="user-testing-create-environment-required"
                  >
                    No client picked
                  </p>
                ) : null}
                {!environmentsSettled ? (
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="user-testing-create-environments-loading"
                  >
                    Loading this project&apos;s setup…
                  </p>
                ) : null}
                {/* The gate that would have saved a broken study: a setup with
                    no servers publishes fine and then refuses to open, and
                    neither the creator's nor the tester's error names the
                    cause. Said on press, directly under the server group that
                    fixes it.

                    One message for one problem — "this setup reaches no
                    server". Whether that is because the client carries none of
                    its own or because no group is attached is a distinction the
                    creator cannot act on differently: the fix is the same
                    control either way. */}
                {showServersError ? (
                  <p
                    className="text-xs text-destructive"
                    role="alert"
                    data-testid="user-testing-create-servers-required"
                  >
                    No server picked
                  </p>
                ) : null}
                {computersEnabled ? (
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="user-testing-create-cloud-note"
                  >
                    Tester-session computer commands run in MCPJam cloud
                    sandboxes, never on the machine serving this inspector.
                  </p>
                ) : null}
              </div>

              <div className="space-y-2">
                <Label>Who can open it</Label>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      data-testid="user-testing-create-access"
                      disabled={isSaving}
                      className="flex w-full items-center gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-60"
                    >
                      <span className="flex-1 truncate text-left">
                        {accessLabel?.label}
                      </span>
                      <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="w-[var(--radix-dropdown-menu-trigger-width)]"
                  >
                    <DropdownMenuRadioGroup
                      value={accessPreset}
                      onValueChange={(v) => {
                        const next = v as ScenarioAccessPreset;
                        const option = accessOptions.find(
                          (o) => o.value === next,
                        );
                        if (option?.disabled) return;
                        setAccessPreset(
                          clampScenarioAccessPreset(next, accessCeiling),
                        );
                      }}
                    >
                      {accessOptions.map((option) => (
                        <DropdownMenuRadioItem
                          key={option.value}
                          value={option.value}
                          disabled={option.disabled}
                        >
                          {option.label}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                {accessLabel ? (
                  <p className="text-xs text-muted-foreground">
                    {accessLabel.description}
                  </p>
                ) : null}
                {accessCeilingNote ? (
                  <p className="text-xs text-muted-foreground">
                    {accessCeilingNote}
                  </p>
                ) : null}
              </div>

              {/* Per-turn ratings, asked here rather than only after the fact
                  (BB-126). It is a decision about the study being published, and
                  finding it in a settings screen afterwards means the first
                  testers were never asked. */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <Label
                    htmlFor="user-testing-create-ratings"
                    className="text-sm font-semibold"
                  >
                    Turn on user ratings for every turn
                  </Label>
                  <Switch
                    id="user-testing-create-ratings"
                    checked={perTurnRatings}
                    disabled={isSaving}
                    onCheckedChange={setPerTurnRatings}
                    data-testid="user-testing-create-ratings"
                  />
                </div>
                <p className="text-[13px] leading-relaxed text-foreground">
                  Testers will be able to rate each response and leave a
                  comment. Ratings will appear in the Sessions tab.
                </p>
                {/* Only while the switch is on: a widget style is a question about
                    a widget nobody is being shown otherwise. Same rule the
                    post-create toggle follows. */}
                {perTurnRatings ? (
                  <div
                    role="radiogroup"
                    aria-label="Rating widget style"
                    // Bordered track, and the selected pill carries a border of
                    // its own. `bg-background` on `bg-muted/50` alone is all but
                    // invisible in dark mode, which is exactly how a tester
                    // reported being unable to see which style was picked
                    // (BB-176).
                    className="inline-flex rounded-lg border border-border/60 bg-muted p-0.5"
                    data-testid="user-testing-create-rating-style"
                  >
                    {RATING_STYLE_OPTIONS.map((option) => {
                      const active = ratingStyle === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={isSaving}
                          onClick={() => setRatingStyle(option.value)}
                          data-testid={`user-testing-create-rating-style-${option.value}`}
                          className={cn(
                            "rounded-md px-2.5 py-1 text-xs transition-colors",
                            active
                              ? "border border-border bg-background font-semibold text-foreground shadow-sm"
                              : "border border-transparent font-medium text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="mt-7 flex items-center justify-end gap-2">
              <Button variant="ghost" onClick={onCancel} disabled={isSaving}>
                Cancel
              </Button>
              {/* Never disabled — see `handleContinue`. */}
              <Button
                onClick={handleContinue}
                data-testid="user-testing-create-continue"
              >
                Continue
              </Button>
            </div>
          </>
        ) : (
          <>
            <h1 className="mt-3 text-2xl font-semibold tracking-[-0.02em] text-foreground">
              What should they try?
            </h1>
            <p className="mt-1.5 text-sm font-medium leading-relaxed text-foreground">
              Your testers will see this list in the top right. Skip this step
              if they can just chat directly.
            </p>

            <div className="mt-6">
              <ScenarioTaskListEditor
                value={taskDrafts}
                onChange={setTaskDrafts}
                disabled={isSaving}
                testIdPrefix="user-testing-create"
              />
            </div>

            <div className="mt-7 flex items-center justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => setStep("study")}
                disabled={isSaving}
                data-testid="user-testing-create-back-step"
              >
                Back
              </Button>
              <Button
                onClick={() => void handleSave()}
                disabled={!canAdvance}
                data-testid="user-testing-create-save"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="mr-1.5 size-4 animate-spin" />
                    Creating…
                  </>
                ) : (
                  "Create study"
                )}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
