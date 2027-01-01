import { hostComposerClasses } from "@/lib/host-composer-presentation";
import {
  registerComposerSlot,
  useComposerForms,
} from "@/components/elicitation/composer-form-store";
import { ComposerFormStatus } from "./chat-input/form-status";
import { CancelSendingIcon } from "./cancel-sending-icon";
import { pluginMentionToken } from "@/shared/plugin-mentions";
import {
  scopedMentionToken,
  type MentionComposer,
  type MentionPlugin,
  type MentionToken,
} from "./chat-input/prompts/mentions-popover";
import { PluginServerIcon } from "./chat-input/plugin-server-icon";
import {
  ContextAttachmentList,
  type ContextAttachment,
} from "./chat-input/attachments/context-attachment-chip";
import {
  useRef,
  useState,
  useCallback,
  useLayoutEffect,
  useMemo,
  useEffect,
} from "react";
import type { SkillsSource } from "@/lib/apis/mcp-skills-api";
import type {
  ChangeEvent,
  ClipboardEvent,
  Dispatch,
  DragEvent,
  FormEvent,
  KeyboardEvent,
  ReactNode,
  SetStateAction,
} from "react";
import { cn } from "@/lib/chat-utils";
import { Alert } from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { SearchInput } from "@/components/ui/search-input";
import { CooldownRetryButton } from "@/components/billing/CooldownRetryButton";
import {
  buildVoiceBudgetRefusal,
  buildVoiceConcurrencyRefusal,
  buildVoiceRateLimitRefusal,
  extractLimitRefusal,
} from "@/lib/limit-refusal-adapter";
import {
  resolveLimitPresentation,
  type LimitRefusal,
} from "@/shared/limit-refusal";
import { TextareaAutosize } from "@/components/ui/textarea-autosize";
import { PromptsPopover } from "@/components/chat-v2/chat-input/prompts/mcp-prompts-popover";
import {
  ArrowUp,
  Square,
  Paperclip,
  ShieldCheck,
  Plus,
  Settings2,
  Loader2,
  Mic,
  X,
} from "lucide-react";
import { Switch } from "@mcpjam/design-system/switch";
import { FileAttachmentCard } from "@/components/chat-v2/chat-input/attachments/file-attachment-card";
import {
  type FileAttachment,
  validateFile,
  createFileAttachment,
  revokeFileAttachmentUrls,
  getFileInputAccept,
} from "@/components/chat-v2/chat-input/attachments/file-utils";
import {
  DisabledReasonTooltip,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  ModelSelector,
  type ModelSelectorEffortProps,
  type ModelSelectorHarnessScope,
} from "@/components/chat-v2/chat-input/model-selector";
import { EffortControl } from "@/components/effort/effort-control";
import { reasoningEffortDefaultForRow } from "@/lib/reasoning-effort-options";
import type { ModelReasoningEffort } from "@mcpjam/sdk/browser";
import type { ClientSelectorData } from "@/components/chat-v2/chat-input/client-selector";
import {
  ExecutionTargetChip,
  type ExecutionTargetChipData,
} from "@/components/chat-v2/chat-input/execution-target-chip";
import { ModelDefinition, ServerFormData } from "@/shared/types";
import type { ServerWithName } from "@/hooks/use-app-state";
import { DEFAULT_SYSTEM_PROMPT } from "@/components/chat-v2/shared/chat-helpers";
import { useTextareaCaretPosition } from "@/hooks/use-textarea-caret-position";
import {
  caretIsOnFirstLine,
  caretIsOnLastLine,
  navigateInputHistory,
  type InputHistoryNavigation,
} from "@/components/chat-v2/chat-input/input-history";
import {
  type MCPPromptResult,
  isMCPPromptsRequested,
} from "@/components/chat-v2/chat-input/prompts/mcp-prompts-popover";
import { MCPPromptResultCard } from "@/components/chat-v2/chat-input/prompts/mcp-prompt-result-card";
import type { SkillResult } from "@/components/chat-v2/chat-input/skills/skill-types";
import { SkillResultCard } from "@/components/chat-v2/chat-input/skills/skill-result-card";
import {
  useScenarioHostStyle,
  useScenarioHostTheme,
} from "@/contexts/scenario-client-style-context";
import { usePlaygroundTerminalPresentation } from "@/contexts/playground-terminal-presentation";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import {
  getScenarioHostFamily,
  type ScenarioHostStyle,
} from "@/lib/scenario-client-style";
import { useClientPageServices } from "@/components/client-workspace/client-page-services";
import { useClientPageDevtools } from "@/components/client-workspace/client-page-devtools";

const VOICE_TRANSCRIPTION_MODEL = "openai/whisper-1";
// Sit just above the proxy/backend 55s ceiling so the client never gives up on
// a request the server is still running (and will bill): the server's own
// timeout returns a proper error first instead of the client abandoning a call
// that still charges for a transcript the user never sees. Users can always
// hit cancel to stop sooner.
const VOICE_TRANSCRIPTION_TIMEOUT_MS = 60_000;
const VOICE_TRANSCRIPTION_GUARD_MS = VOICE_TRANSCRIPTION_TIMEOUT_MS + 2_000;
const VOICE_TRANSCRIPTION_TIMEOUT_MESSAGE =
  "Voice transcription timed out. Try a shorter recording.";
const VOICE_TRANSCRIPTION_IN_PROGRESS_CODE = "voice_transcription_in_progress";
const VOICE_TRANSCRIPTION_IN_PROGRESS_MESSAGE =
  "Another voice message is still processing. Try again in a moment.";
const VOICE_GLOBAL_MAX_SECONDS = 180;
const VOICE_WARNING_THRESHOLD_SECONDS = 300;

function formatVoiceSeconds(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (remainder === 0) {
    return `${minutes} min`;
  }
  return `${minutes} min ${remainder}s`;
}

const SUPPORTED_RECORDING_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/ogg",
];

type VoiceInputState = "idle" | "recording" | "transcribing";

type TranscriptionAbortState = {
  controller: AbortController;
  reason: "timeout" | null;
};

type VoiceInputBackendContext = {
  projectId?: string | null;
  selectedServerIds?: string[];
  scenarioId?: string;
  accessVersion?: number;
};

function getPreferredRecordingMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  if (typeof MediaRecorder.isTypeSupported !== "function") return undefined;

  return SUPPORTED_RECORDING_MIME_TYPES.find((mimeType) =>
    MediaRecorder.isTypeSupported(mimeType),
  );
}

function getAudioFormatFromMimeType(mimeType: string): string {
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("webm")) return "webm";
  if (normalized.includes("mp4")) return "m4a";
  if (normalized.includes("ogg")) return "ogg";
  if (normalized.includes("mpeg")) return "mp3";
  if (normalized.includes("wav")) return "wav";
  if (normalized.includes("flac")) return "flac";
  if (normalized.includes("aac")) return "aac";
  return "webm";
}

async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof blob.arrayBuffer !== "function") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const [, base64 = ""] = result.split(",");
        resolve(base64);
      };
      reader.onerror = () =>
        reject(reader.error ?? new Error("Failed to read audio data."));
      reader.readAsDataURL(blob);
    });
  }

  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }

  return btoa(binary);
}

function mergeTranscriptIntoDraft(draft: string, transcript: string): string {
  const trimmedTranscript = transcript.trim();
  if (!trimmedTranscript) return draft;
  if (!draft.trim()) return trimmedTranscript;
  if (/\s$/.test(draft)) return `${draft}${trimmedTranscript}`;
  return `${draft} ${trimmedTranscript}`;
}

type AttachmentInputSource = "picker" | "paste" | "drop";

const FILE_TRANSFER_TYPE = "Files";
const DROP_OVERLAY_TEXT = "Drop image or file to attach";

function hasFileTransfer(types: DataTransfer["types"] | readonly string[]) {
  return Array.from(types).includes(FILE_TRANSFER_TYPE);
}

function getExtensionForMediaType(mediaType: string): string {
  const extensionByMediaType: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "application/pdf": "pdf",
    "application/json": "json",
    "text/plain": "txt",
    "text/csv": "csv",
  };

  return extensionByMediaType[mediaType] ?? "bin";
}

function normalizeIncomingFile(
  file: File,
  source: AttachmentInputSource,
  index: number,
): File {
  if (source !== "paste" || file.name.trim().length > 0) {
    return file;
  }

  const isImage = file.type.startsWith("image/");
  const prefix = isImage ? "pasted-image" : "pasted-file";
  const extension = getExtensionForMediaType(file.type);

  return new File([file], `${prefix}-${index + 1}.${extension}`, {
    type: file.type,
    lastModified: file.lastModified,
  });
}

function getFilesFromClipboardData(dataTransfer: DataTransfer): File[] {
  const filesFromItems = Array.from(dataTransfer.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);

  if (filesFromItems.length > 0) {
    return filesFromItems;
  }

  return Array.from(dataTransfer.files);
}

/** Stable identity, so the default never re-triggers a memo downstream. */
const EMPTY_INPUT_HISTORY: readonly string[] = [];

interface ChatInputProps {
  mentions?: MentionComposer;
  /**
   * The plugin workspace of this chat. Extension forms for it take the
   * composer's place. Independent of mentions: a client may turn mentions off
   * and keep forms on. Falls back to the mention composer's workspace.
   */
  formWorkspaceId?: string;
  contextAttachments?: ContextAttachment[];
  value: string;
  onChange: (value: string) => void;
  /**
   * What Up/Down walk through, newest first — the thread's own user messages
   * (see `input-history.ts`). Omitted by surfaces with no thread behind them,
   * and the arrows then belong entirely to the caret.
   */
  inputHistory?: readonly string[];
  onSubmit: (
    event: FormEvent<HTMLFormElement>,
    additionalInput?: string,
  ) => void;
  stop: () => void;
  disabled?: boolean;
  submitDisabled?: boolean;
  /** Why Send is off, shown in its tooltip (an out-of-credits model). */
  submitDisabledReason?: string;
  isLoading?: boolean;
  /** A send is being prepared: Enter is refused and Send shows a spinner. */
  isSubmitting?: boolean;
  /** Cancels the send being prepared; without it the spinner is disabled. */
  onCancelSubmit?: () => void;
  canStop?: boolean;
  placeholder?: string;
  className?: string;
  currentModel: ModelDefinition;
  availableModels: ModelDefinition[];
  /** The client(s) the model runs on; see `ModelSelectorHarnessScope`. */
  harnessScope: ModelSelectorHarnessScope;
  onModelChange: (
    model: ModelDefinition,
    options?: { userInitiated?: boolean },
  ) => void;
  onModelSelectorOpenChange?: (open: boolean) => void;
  multiModelEnabled?: boolean;
  selectedModels?: ModelDefinition[];
  onSelectedModelsChange?: (models: ModelDefinition[]) => void;
  onMultiModelEnabledChange?: (enabled: boolean) => void;
  enableMultiModel?: boolean;
  /** Playground-only: renders a client chip beside the model chip. */
  clientSelector?: ClientSelectorData;
  /** The compare composer sends to multiple clients with their own styles. */
  sharedClientComposer?: boolean;
  /**
   * Where this turn's Claude Code agent runs, as a chip in the toolbar.
   *
   * A DATA prop, mirroring `clientSelector`: one key on
   * `sharedChatInputProps` reaches all six `<ChatInput>` sites, and the
   * component itself owns no lifecycle. The dialog it opens lives in
   * PlaygroundMain, once — six composers each owning their own would be six
   * dialogs racing one approval.
   */
  executionTarget?: ExecutionTargetChipData;
  systemPrompt: string;
  onSystemPromptChange: (prompt: string) => void;
  temperature: number;
  onTemperatureChange: (temperature: number) => void;
  /**
   * Reasoning effort chip beside the model picker in single-model mode.
   * In compare mode, efforts are edited in the model picker modal.
   * `reasoningEffortLevels` is the row's supported list; empty hides the chip.
   * While an effort is set the temperature slider is disabled and the turn
   * omits temperature.
   */
  reasoningEffort?: ModelReasoningEffort;
  reasoningEffortLevels?: readonly ModelReasoningEffort[];
  onReasoningEffortChange?: (effort: ModelReasoningEffort | undefined) => void;
  /**
   * Efforts in the model menu: each model opens its efforts to the side
   * (single mode picks model + effort; compare mode toggles model × effort
   * panes). Omitted, the menu picks models only.
   */
  modelEfforts?: ModelSelectorEffortProps;
  hasMessages?: boolean;
  onResetChat: () => void;
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  selectedServers?: string[];
  mcpToolsTokenCount?: Record<string, number> | null;
  mcpToolsTokenCountErrors?: Record<string, string> | null;
  mcpToolsTokenCountLoading?: boolean;
  connectedOrConnectingServerConfigs?: Record<string, { name: string }>;
  systemPromptTokenCount?: number | null;
  systemPromptTokenCountLoading?: boolean;
  mcpPromptResults: MCPPromptResult[];
  onChangeMcpPromptResults: Dispatch<SetStateAction<MCPPromptResult[]>>;
  skillResults: SkillResult[];
  onChangeSkillResults: Dispatch<SetStateAction<SkillResult[]>>;
  /** File attachments for the message */
  fileAttachments?: FileAttachment[];
  /** Callback when file attachments change */
  onChangeFileAttachments?: (files: FileAttachment[]) => void;
  requireToolApproval?: boolean;
  onRequireToolApprovalChange?: (enabled: boolean) => void;
  minimalMode?: boolean;
  hideExecutionControls?: boolean;
  /** Allow the context popover while the surrounding surface is minimal. */
  showContextPopover?: boolean;
  /** Main chat: show the Claude/ChatGPT host-style selector in the "+" menu. */
  showHostStyleSelector?: boolean;
  /** Current host style for the selector UI. */
  hostStyle?: ScenarioHostStyle;
  /** Shared host-style setter. */
  onHostStyleChange?: (hostStyle: ScenarioHostStyle) => void;
  /** Onboarding: pulse the send button with glow animation */
  pulseSubmit?: boolean;
  /** Move the textarea caret to the end when this trigger changes */
  moveCaretToEndTrigger?: number;
  /** All project servers for the "+" dropdown server toggles. */
  allServerConfigs?: Record<string, ServerWithName>;
  /**
   * Servers the project's installed plugins add to every turn. The chat route
   * connects them itself, so they are shown as on, labelled with their plugin,
   * and cannot be toggled here (a plugin is managed from its server's Settings).
   */
  pluginServers?: ReadonlyArray<{
    serverId: string;
    name: string;
    pluginLabel: string;
  }>;
  appNavigation?: ReactNode;
  /**
   * @deprecated Connectivity is now the single source of truth — the popover
   * toggle connects/disconnects via `onDisconnectServer`/`onReconnectServer`
   * rather than maintaining a separate per-chat selection. Kept so existing
   * callers compile; no longer read here.
   */
  onServerToggle?: (serverName: string) => void;
  /** Reconnect a disconnected server. */
  onReconnectServer?: (serverName: string) => Promise<void>;
  /**
   * Disconnect a connected server. Connectivity is the single source of
   * truth for which servers the Playground uses, so toggling a server off
   * here unplugs it (it stays in the list as a "Connect" row).
   */
  onDisconnectServer?: (serverName: string) => void;
  /** Add a new server (opens the add-server modal). */
  onAddServer?: (formData: ServerFormData) => void;
  /** Server-side context used to bill voice transcription to MCPJam credits. */
  voiceInputContext?: VoiceInputBackendContext;
  /** WorkOS/guest bearer used by local inspector routes to resolve provider keys. */
  voiceInputAuthHeaders?: Record<string, string>;
  /** Hosted scenario: optional servers not yet connected (Add server popover). */
  scenarioAttachableServers?: Array<{
    serverId: string;
    serverName: string;
    useOAuth: boolean;
  }>;
  onAttachScenarioServer?: (serverId: string) => void;
  /**
   * Opens the org's model providers page from the model picker's "Your
   * providers" footer. Passed only when the viewer may open org settings.
   */
  onManageOrgProviders?: () => void;
  /**
   * The organization requires its own provider keys for AI features; the
   * model picker then offers only organization models and, when none can be
   * picked, says how to get one.
   */
  requireOrgKeys?: boolean;
  /**
   * Environment mode (Project Environments): the environment's resolved
   * servers, id-first from the preview. When present (even empty) this
   * REPLACES the ad-hoc rows above in the "+" menu — environment servers are
   * connected by the backend on every turn, so there is no browser connection
   * to manage and a "Connect" button would be a dead control. The toggle is
   * the per-turn narrowing override, not a connect/disconnect.
   */
  environmentServers?: Array<{
    serverId: string;
    name: string;
    enabled: boolean;
    source?: string | null;
  }>;
  onEnvironmentServerToggle?: (serverId: string, enabled: boolean) => void;
  /**
   * True when the toggles above hold a per-turn override (some server was
   * turned off/on for this session). Renders the Modified marker + reset —
   * this menu is the ONLY surface for the override now, so the honesty
   * affordance lives here too.
   */
  environmentServersOverridden?: boolean;
  onResetEnvironmentServers?: () => void;
  /**
   * Banner rendered inside the composer, above everything else.
   *
   * Exists for statements the composer has to make ABOUT ITSELF — today, that
   * a reopened conversation's as-run host/environment was never recorded, so
   * these controls are the viewer's current selection rather than history (see
   * `ConversationTargetNotice`). Rendered here rather than by each caller
   * because there are six `<ChatInput>` sites and the notice must not be
   * reachable from only some of them.
   */
  notice?: ReactNode;
  renderVoiceLimitNotice?: (args: {
    refusal: LimitRefusal;
    onRetry: () => void;
  }) => ReactNode;
}

export function ChatInput({
  value,
  onChange,
  inputHistory = EMPTY_INPUT_HISTORY,
  onSubmit,
  stop,
  disabled = false,
  submitDisabled = false,
  submitDisabledReason,
  isLoading = false,
  isSubmitting = false,
  onCancelSubmit,
  canStop = false,
  placeholder = "Type your message...",
  className,
  currentModel,
  availableModels,
  harnessScope,
  onModelChange,
  onModelSelectorOpenChange,
  multiModelEnabled = false,
  selectedModels,
  onSelectedModelsChange,
  onMultiModelEnabledChange,
  enableMultiModel = false,
  clientSelector,
  sharedClientComposer = false,
  executionTarget,
  systemPrompt,
  onSystemPromptChange,
  temperature,
  onTemperatureChange,
  reasoningEffort,
  reasoningEffortLevels,
  onReasoningEffortChange,
  modelEfforts,
  onResetChat,
  hasMessages = false,
  tokenUsage,
  selectedServers,
  mcpToolsTokenCount,
  mcpToolsTokenCountErrors,
  mcpToolsTokenCountLoading = false,
  connectedOrConnectingServerConfigs,
  systemPromptTokenCount,
  systemPromptTokenCountLoading = false,
  mcpPromptResults,
  onChangeMcpPromptResults,
  skillResults,
  onChangeSkillResults,
  fileAttachments = [],
  onChangeFileAttachments,
  requireToolApproval = false,
  onRequireToolApprovalChange,
  minimalMode = false,
  hideExecutionControls = false,
  showContextPopover,
  showHostStyleSelector = false,
  hostStyle,
  onHostStyleChange,
  pulseSubmit = false,
  moveCaretToEndTrigger,
  allServerConfigs,
  pluginServers,
  appNavigation,
  onReconnectServer,
  onDisconnectServer,
  onAddServer,
  voiceInputContext,
  voiceInputAuthHeaders,
  scenarioAttachableServers,
  onAttachScenarioServer,
  onManageOrgProviders,
  requireOrgKeys,
  environmentServers,
  onEnvironmentServerToggle,
  environmentServersOverridden = false,
  onResetEnvironmentServers,
  notice,
  renderVoiceLimitNotice,
  mentions,
  formWorkspaceId: formWorkspaceIdProp,
  contextAttachments = [],
}: ChatInputProps) {
  // The project LIBRARY half of the `/` picker: list/load skills from the
  // project's Convex source (Playground carries the id via `clientSelector`).
  //
  // NOT gated on `HOSTED_MODE` any more. It was, back when the picker showed
  // one source or the other and hosted was the only mode with a library to
  // show — which meant a local user's own project skills were unreachable from
  // chat, though they are exactly what the library exists for. The picker now
  // merges both halves (see SkillsPopoverSection), so this is simply "is there
  // a library to read": a Convex project id exists in both modes, and an
  // unsynced project has none, which keeps the half off by itself.
  //
  // Still gated behind the `skills-enabled` flag until QA completes. Memoized
  // so the popover's fetch effects don't re-run every render.
  const {
    authFetch,
    telemetry: { track },
    useCreditBalance,
    useFeatureFlag,
  } = useClientPageServices();
  const skillsEnabled = useFeatureFlag("skills-enabled");
  // Playground tools come only from the surface's devtools handle.
  const devtools = useClientPageDevtools();
  const ClientChip = devtools?.view("client-chip");
  const ClientStylePills = devtools?.view("client-style-selector");
  const SystemPrompt = devtools?.view("system-prompt");
  const AddServer = devtools?.view("add-server");
  const TokenPopover = devtools?.view("token-popover");
  // Skills over MCP (SEP-2640): the selected servers ARE the candidate
  // providers. `connected: true` because a server only reaches
  // `selectedServers` once it is attached to this turn; the API still answers
  // `support.active: false` for any connection where the extension is not
  // mutually declared, so a non-declaring server contributes nothing either
  // way.
  //
  // MEMOIZED on a stable signature. Rebuilding the array every render would
  // give the consuming effect a fresh reference each pass, and since that
  // effect fetches, every completed fetch would trigger the next one.
  // JSON, not concatenation: a server id may contain the separator, and two
  // different selections that concatenate alike would reuse a stale array.
  const selectedServersSignature = JSON.stringify(selectedServers ?? []);
  const serverSkillProviders = useMemo(
    () =>
      (selectedServers ?? []).map((serverId) => ({
        serverId,
        label: serverId,
        connected: true,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedServersSignature],
  );

  const skillsSource = useMemo<SkillsSource | undefined>(
    () =>
      skillsEnabled && clientSelector?.cloudProjectId
        ? { kind: "cloud", projectId: clientSelector.cloudProjectId }
        : undefined,
    [clientSelector?.cloudProjectId, skillsEnabled],
  );
  const scenarioHostStyle = useScenarioHostStyle();
  const terminalPresentation = usePlaygroundTerminalPresentation();
  const scenarioHostTheme = useScenarioHostTheme();
  const globalThemeMode = usePreferencesStore((s) => s.themeMode);
  const resolvedThemeMode = scenarioHostTheme ?? globalThemeMode;
  const isDarkScenarioTheme = resolvedThemeMode === "dark";
  const formRef = useRef<HTMLFormElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /**
   * Where an Up/Down walk through past messages currently stands — see
   * `input-history.ts`. A ref, not state: nothing renders off it (the recalled
   * text goes out through `onChange` like any other edit), and it must be
   * readable by the very next keypress rather than after a commit.
   */
  const historyNavigationRef = useRef<InputHistoryNavigation | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const recordedAudioChunksRef = useRef<Blob[]>([]);
  const lastRecordedAudioRef = useRef<Blob | null>(null);
  const recordingMimeTypeRef = useRef("audio/webm");
  const recordingFinalizedRef = useRef(false);
  const stopFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const recordingCapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const fileErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordingStartedAtRef = useRef<number | null>(null);
  const recordingDurationSecondsRef = useRef<number>(0);
  const transcriptionRunRef = useRef(0);
  const transcriptionAbortRef = useRef<TranscriptionAbortState | null>(null);
  const mountedRef = useRef(true);
  const valueRef = useRef(value);
  // The user's writes to the draft; a send's own trim is not one. A pick
  // compares the count from its render with the latest.
  const [writes, setWrites] = useState(0);
  const writesRef = useRef(0);
  const change = useCallback(
    (next: string) => {
      writesRef.current += 1;
      setWrites(writesRef.current);
      onChange(next);
    },
    [onChange],
  );
  const [caretIndex, setCaretIndex] = useState(0);
  // Extension forms for this chat take the composer's place. The draft and
  // every composer control stay mounted (hidden) underneath and come back
  // when the last pending form is answered.
  const formWorkspaceId = formWorkspaceIdProp ?? mentions?.workspaceId;
  const pendingForms = useComposerForms(formWorkspaceId);
  const formCardActive = pendingForms.length > 0;
  const formSlotRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = formSlotRef.current;
    if (!formWorkspaceId || !element) return;
    return registerComposerSlot(formWorkspaceId, element);
  }, [formWorkspaceId]);
  const formCardWasActive = useRef(formCardActive);
  useEffect(() => {
    // The draft comes back with focus once the last form is answered.
    if (formCardWasActive.current && !formCardActive)
      textareaRef.current?.focus();
    formCardWasActive.current = formCardActive;
  }, [formCardActive]);
  const [dismissedMention, setDismissedMention] = useState<string | null>(null);
  // Two-step "@": a picked plugin scopes the search to itself from its "@"
  // onward, spaces allowed, until a result is picked or Esc.
  const [mentionScope, setMentionScope] = useState<{
    plugin: MentionPlugin;
    anchor: number;
    composer: string;
  } | null>(null);
  const scopedMention =
    mentions && mentionScope?.composer === mentions.scope ? mentionScope : null;
  const mentionAt = (
    caret: number,
  ): { token: MentionToken; scoped: boolean } | undefined => {
    if (!mentions) return;
    if (scopedMention) {
      const token = scopedMentionToken(value, caret, scopedMention.anchor);
      return token ? { token, scoped: true } : undefined;
    }
    const token = pluginMentionToken(value, caret);
    if (!token || JSON.stringify(token) === dismissedMention) return;
    return { token, scoped: false };
  };
  const openMention = mentionAt(caretIndex);
  const scopeAlive =
    !!scopedMention &&
    !!scopedMentionToken(value, caretIndex, scopedMention.anchor);
  useEffect(() => {
    // A scope ends when its "@" is gone, the caret leaves it, or the chat
    // changes underneath it.
    if (mentionScope && !scopeAlive) setMentionScope(null);
  }, [mentionScope, scopeAlive]);
  const dismissMention = (caret: number) => {
    if (scopedMention) setMentionScope(null);
    // Keep the plain "@word" picker from reopening on the same token.
    setDismissedMention(
      JSON.stringify(pluginMentionToken(value, caret) ?? null),
    );
  };
  const pickMentionPlugin = (plugin: MentionPlugin, token: MentionToken) => {
    if (!mentions) return;
    // The typed "@query" collapses to the plugin's "@" anchor.
    change(value.slice(0, token.start) + "@" + value.slice(token.end));
    const caret = token.start + 1;
    setCaretIndex(caret);
    setMentionScope({ plugin, anchor: token.start, composer: mentions.scope });
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(caret, caret);
    });
  };
  const [mcpPromptPopoverKeyTrigger, setMcpPromptPopoverKeyTrigger] = useState<
    string | null
  >(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileDragDepth, setFileDragDepth] = useState(0);
  const [voiceInputState, setVoiceInputState] =
    useState<VoiceInputState>("idle");
  const [voiceInputError, setVoiceInputError] = useState<string | null>(null);
  const [voiceLimitRefusal, setVoiceLimitRefusal] =
    useState<LimitRefusal | null>(null);
  const creditBalance = useCreditBalance();
  const voiceSecondsRemaining = creditBalance?.voiceSecondsRemaining;
  const voiceRecordingCapSeconds =
    voiceSecondsRemaining == null
      ? VOICE_GLOBAL_MAX_SECONDS
      : Math.min(VOICE_GLOBAL_MAX_SECONDS, voiceSecondsRemaining);
  const voiceBudgetWarning =
    voiceSecondsRemaining != null &&
    voiceSecondsRemaining > 0 &&
    voiceSecondsRemaining < VOICE_WARNING_THRESHOLD_SECONDS
      ? // Only promise an early auto-stop when the remaining budget is actually
        // tighter than the global per-recording cap; above it, the cap stops
        // the recording regardless of budget.
        voiceSecondsRemaining < VOICE_GLOBAL_MAX_SECONDS
        ? `You have about ${formatVoiceSeconds(
            voiceSecondsRemaining,
          )} of voice left today — recording will stop when it runs out.`
        : `You have about ${formatVoiceSeconds(
            voiceSecondsRemaining,
          )} of voice left today.`
      : null;
  const voiceBudgetExhausted =
    voiceSecondsRemaining != null && voiceSecondsRemaining <= 0;
  const [plusPopoverOpen, setPlusPopoverOpen] = useState(false);
  const [serverSearchQuery, setServerSearchQuery] = useState("");
  const handlePlusPopoverOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !plusPopoverOpen) {
      track("chat_options_plus_clicked", { location: "chat_input" });
    }
    if (!nextOpen) {
      setServerSearchQuery("");
    }
    setPlusPopoverOpen(nextOpen);
  };
  const [addServerModalOpen, setAddServerModalOpen] = useState(false);
  const [systemPromptOpen, setSystemPromptOpen] = useState(false);
  const selectorHostStyle = hostStyle ?? scenarioHostStyle;
  const hasServerRows = Boolean(
    allServerConfigs &&
      onDisconnectServer &&
      Object.keys(allServerConfigs).length > 0,
  );
  const pluginServerRows = pluginServers ?? [];
  // Environment mode replaces the ad-hoc section outright — presence of the
  // prop (not its length) is the mode switch, so an environment that resolves
  // to zero servers shows no dead "Add server"/Connect controls either.
  //
  // `environmentServersOverridden` keeps the section even at zero servers: an
  // override survives live edits of the environment (by design), so an
  // environment edited down to zero servers can still carry a live override —
  // a retained id can still run if it's an authorized project server. Hiding
  // the section then would hide the Modified marker AND the only way to reset.
  const isEnvironmentServerMode = environmentServers !== undefined;
  const environmentSectionVisible =
    isEnvironmentServerMode &&
    (environmentServers.length > 0 || environmentServersOverridden);
  const hasServerOptions = isEnvironmentServerMode
    ? environmentSectionVisible
    : Boolean(
        (onAddServer && AddServer) ||
          hasServerRows ||
          pluginServerRows.length > 0,
      );
  const normalizedServerSearch = serverSearchQuery.trim().toLowerCase();
  const hasSearchableServers = isEnvironmentServerMode
    ? environmentServers.length > 0
    : hasServerRows || pluginServerRows.length > 0;
  const filteredEnvironmentServers = isEnvironmentServerMode
    ? normalizedServerSearch
      ? environmentServers.filter((server) =>
          server.name.toLowerCase().includes(normalizedServerSearch),
        )
      : environmentServers
    : [];
  const filteredServerEntries =
    !isEnvironmentServerMode && allServerConfigs && onDisconnectServer
      ? Object.entries(allServerConfigs)
          .filter(
            ([name]) =>
              !normalizedServerSearch ||
              name.toLowerCase().includes(normalizedServerSearch),
          )
          .sort(([aName, a], [bName, b]) => {
            const statusOrder: Record<string, number> = {
              connected: 0,
              connecting: 1,
              failed: 2,
            };
            const aOrder = statusOrder[a.connectionStatus] ?? 3;
            const bOrder = statusOrder[b.connectionStatus] ?? 3;
            if (aOrder !== bOrder) return aOrder - bOrder;
            return aName.localeCompare(bName);
          })
      : [];
  const filteredPluginServerRows = !isEnvironmentServerMode
    ? normalizedServerSearch
      ? pluginServerRows.filter(
          (server) =>
            server.name.toLowerCase().includes(normalizedServerSearch) ||
            server.pluginLabel.toLowerCase().includes(normalizedServerSearch),
        )
      : pluginServerRows
    : [];
  const hasNoMatchingServers =
    Boolean(normalizedServerSearch) &&
    (isEnvironmentServerMode
      ? filteredEnvironmentServers.length === 0
      : filteredServerEntries.length === 0 &&
        filteredPluginServerRows.length === 0);
  const showHostStyleSelectorControl =
    showHostStyleSelector &&
    Boolean(selectorHostStyle) &&
    Boolean(onHostStyleChange);

  const caret = useTextareaCaretPosition(
    textareaRef,
    containerRef,
    value,
    caretIndex,
  );

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  const stopAudioStream = useCallback(() => {
    audioStreamRef.current?.getTracks().forEach((track) => track.stop());
    audioStreamRef.current = null;
  }, []);

  const clearStopFallbackTimer = useCallback(() => {
    if (!stopFallbackTimerRef.current) return;
    clearTimeout(stopFallbackTimerRef.current);
    stopFallbackTimerRef.current = null;
  }, []);

  const clearRecordingCapTimer = useCallback(() => {
    if (!recordingCapTimerRef.current) return;
    clearTimeout(recordingCapTimerRef.current);
    recordingCapTimerRef.current = null;
  }, []);

  const clearFileErrorTimer = useCallback(() => {
    if (!fileErrorTimerRef.current) return;
    clearTimeout(fileErrorTimerRef.current);
    fileErrorTimerRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearStopFallbackTimer();
      clearRecordingCapTimer();
      clearFileErrorTimer();
      if (mediaRecorderRef.current?.state === "recording") {
        mediaRecorderRef.current.stop();
      }
      transcriptionAbortRef.current?.controller.abort();
      transcriptionAbortRef.current = null;
      stopAudioStream();
    };
  }, [
    clearRecordingCapTimer,
    clearStopFallbackTimer,
    clearFileErrorTimer,
    stopAudioStream,
  ]);

  useLayoutEffect(() => {
    if (moveCaretToEndTrigger === undefined) return;

    const textarea = textareaRef.current;
    if (!textarea) return;

    textarea.focus();
    const end = textarea.value.length;
    textarea.setSelectionRange(end, end);
    setCaretIndex(end);
  }, [moveCaretToEndTrigger]);

  // Remove the "/" that opened the picker. A pick lands after its fetch: a
  // send may have cleared the text before it, so the box ends with the
  // click's text. A user edit or any other change leaves the box as it is.
  const removeSlashTrigger = useCallback(() => {
    const current = valueRef.current;
    const trigger = value.slice(0, caretIndex).match(/\/\s*$/);
    const end = current.length - (value.length - caretIndex);
    const start = end - (trigger?.[0].length ?? 0);
    const edited = writesRef.current !== writes;
    if (!trigger || edited || !value.endsWith(current) || start < 0) return;
    onChange(current.slice(0, start) + current.slice(end));
  }, [value, caretIndex, writes, onChange]);

  const onMCPPromptSelected = useCallback(
    (mcpPromptResult: MCPPromptResult) => {
      onChangeMcpPromptResults((current) => [...current, mcpPromptResult]);
      removeSlashTrigger();
    },
    [onChangeMcpPromptResults, removeSlashTrigger],
  );

  const removeMCPPromptResult = (index: number) => {
    onChangeMcpPromptResults(mcpPromptResults.filter((_, i) => i !== index));
  };

  const canHandleFileTransfers = Boolean(onChangeFileAttachments);
  const canAttachFiles = canHandleFileTransfers && !disabled;
  const isFileDragActive = fileDragDepth > 0;

  // File attachment handlers
  const addFileAttachments = useCallback(
    (files: Iterable<File>, source: AttachmentInputSource) => {
      if (!onChangeFileAttachments) return false;

      const incomingFiles = Array.from(files).map((file, index) =>
        normalizeIncomingFile(file, source, index),
      );
      if (incomingFiles.length === 0) return false;

      setFileError(null);
      const newAttachments: FileAttachment[] = [];
      const errors: string[] = [];

      for (const file of incomingFiles) {
        const validation = validateFile(file);

        if (validation.valid) {
          newAttachments.push(createFileAttachment(file));
        } else {
          errors.push(`${file.name}: ${validation.error}`);
        }
      }

      if (newAttachments.length > 0) {
        onChangeFileAttachments([...fileAttachments, ...newAttachments]);
      }

      if (errors.length > 0) {
        setFileError(errors.join("\n"));
        // Clear error after 5 seconds
        clearFileErrorTimer();
        fileErrorTimerRef.current = setTimeout(() => {
          fileErrorTimerRef.current = null;
          setFileError(null);
        }, 5000);
      }

      return true;
    },
    [fileAttachments, onChangeFileAttachments, clearFileErrorTimer],
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files;
      if (!files || files.length === 0) return;

      addFileAttachments(Array.from(files), "picker");

      // Reset input so the same file can be selected again
      event.target.value = "";
    },
    [addFileAttachments],
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      if (!canAttachFiles) return;

      const files = getFilesFromClipboardData(event.clipboardData);
      if (files.length === 0) return;

      event.preventDefault();
      addFileAttachments(files, "paste");
      textareaRef.current?.focus();
    },
    [addFileAttachments, canAttachFiles],
  );

  const handleDragEnter = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!canHandleFileTransfers || !hasFileTransfer(event.dataTransfer.types))
        return;

      event.preventDefault();
      event.stopPropagation();
      if (disabled) return;

      setFileDragDepth((depth) => depth + 1);
    },
    [canHandleFileTransfers, disabled],
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!canHandleFileTransfers || !hasFileTransfer(event.dataTransfer.types))
        return;

      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = disabled ? "none" : "copy";
    },
    [canHandleFileTransfers, disabled],
  );

  const handleDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!canHandleFileTransfers || !hasFileTransfer(event.dataTransfer.types))
        return;

      event.preventDefault();
      event.stopPropagation();
      if (disabled) return;

      setFileDragDepth((depth) => Math.max(0, depth - 1));
    },
    [canHandleFileTransfers, disabled],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!canHandleFileTransfers || !hasFileTransfer(event.dataTransfer.types))
        return;

      event.preventDefault();
      event.stopPropagation();
      setFileDragDepth(0);
      if (disabled) return;

      addFileAttachments(Array.from(event.dataTransfer.files), "drop");
      textareaRef.current?.focus();
    },
    [addFileAttachments, canHandleFileTransfers, disabled],
  );

  const removeFileAttachment = useCallback(
    (id: string) => {
      if (!onChangeFileAttachments) return;

      const attachment = fileAttachments.find((a) => a.id === id);
      if (attachment) {
        revokeFileAttachmentUrls([attachment]);
      }

      onChangeFileAttachments(fileAttachments.filter((a) => a.id !== id));
    },
    [fileAttachments, onChangeFileAttachments],
  );

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const commitTranscriptToDraft = useCallback(
    (transcript: string) => {
      const nextValue = mergeTranscriptIntoDraft(valueRef.current, transcript);
      if (nextValue === valueRef.current) return;

      change(nextValue);
      valueRef.current = nextValue;

      requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.focus();
        const end = nextValue.length;
        textarea.setSelectionRange(end, end);
        setCaretIndex(end);
      });
    },
    [change],
  );

  const transcribeAudio = useCallback(
    async (audioBlob: Blob): Promise<string> => {
      const abortState: TranscriptionAbortState = {
        controller: new AbortController(),
        reason: null,
      };
      transcriptionAbortRef.current = abortState;
      let timeoutId: number | undefined;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutId = window.setTimeout(() => {
          abortState.reason = "timeout";
          abortState.controller.abort();
          reject(new Error(VOICE_TRANSCRIPTION_TIMEOUT_MESSAGE));
        }, VOICE_TRANSCRIPTION_TIMEOUT_MS);
      });

      const transcriptionRequest = (async () => {
        const base64Audio = await blobToBase64(audioBlob);
        if (abortState.controller.signal.aborted) {
          throw new Error(
            abortState.reason === "timeout"
              ? VOICE_TRANSCRIPTION_TIMEOUT_MESSAGE
              : "Voice transcription was interrupted.",
          );
        }

        const response = await authFetch("/api/web/audio/transcriptions", {
          method: "POST",
          headers: {
            ...voiceInputAuthHeaders,
            "Content-Type": "application/json",
          },
          signal: abortState.controller.signal,
          body: JSON.stringify({
            ...(voiceInputContext?.projectId
              ? { projectId: voiceInputContext.projectId }
              : {}),
            ...(voiceInputContext?.selectedServerIds &&
            voiceInputContext.selectedServerIds.length > 0
              ? { selectedServerIds: voiceInputContext.selectedServerIds }
              : {}),
            ...(voiceInputContext?.scenarioId
              ? { scenarioId: voiceInputContext.scenarioId }
              : {}),
            ...(voiceInputContext?.accessVersion !== undefined
              ? { accessVersion: voiceInputContext.accessVersion }
              : {}),
            model: VOICE_TRANSCRIPTION_MODEL,
            input_audio: {
              data: base64Audio,
              format: getAudioFormatFromMimeType(audioBlob.type),
            },
            ...(recordingDurationSecondsRef.current > 0
              ? {
                  audioDurationSeconds: recordingDurationSecondsRef.current,
                }
              : {}),
          }),
        });

        const result = (await response.json().catch(() => null)) as {
          text?: unknown;
          error?: unknown;
          message?: unknown;
          code?: unknown;
          retryAfter?: unknown;
          retryAfterMs?: unknown;
          refusal?: unknown;
          details?: unknown;
        } | null;

        if (!response.ok) {
          const message =
            result?.code === VOICE_TRANSCRIPTION_IN_PROGRESS_CODE
              ? VOICE_TRANSCRIPTION_IN_PROGRESS_MESSAGE
              : typeof result?.error === "string"
              ? result.error
              : typeof result?.message === "string"
              ? result.message
              : "Voice transcription failed";
          const extracted = extractLimitRefusal(result);
          const retryAfterHeader = response.headers.get("Retry-After");
          const headerSeconds = retryAfterHeader
            ? Number.parseFloat(retryAfterHeader)
            : Number.NaN;
          const retryMs =
            typeof result?.retryAfterMs === "number" &&
            Number.isFinite(result.retryAfterMs) &&
            result.retryAfterMs > 0
              ? result.retryAfterMs
              : typeof result?.retryAfter === "number" &&
                  Number.isFinite(result.retryAfter) &&
                  result.retryAfter > 0
                ? result.retryAfter
                : Number.isFinite(headerSeconds) && headerSeconds > 0
                  ? Math.ceil(headerSeconds * 1000)
                  : undefined;
          if (extracted) {
            setVoiceLimitRefusal(extracted);
          } else if (result?.code === VOICE_TRANSCRIPTION_IN_PROGRESS_CODE) {
            setVoiceLimitRefusal(
              buildVoiceConcurrencyRefusal({ retryAfterMs: retryMs }),
            );
          } else if (result?.code === "user_rate_limit") {
            const detailText =
              typeof result.details === "string" && result.details.trim()
                ? `${message} ${result.details.trim()}`
                : message;
            setVoiceLimitRefusal(
              buildVoiceBudgetRefusal({
                summary: detailText,
                retryAfterMs: retryMs,
              }),
            );
          } else if (
            response.status === 429 ||
            result?.code === "RATE_LIMITED"
          ) {
            setVoiceLimitRefusal(
              buildVoiceRateLimitRefusal({
                summary: message,
                retryAfterMs: retryMs ?? 30_000,
              }),
            );
          }
          throw new Error(message);
        }

        if (!result || typeof result.text !== "string") {
          throw new Error("Voice transcription returned an empty transcript.");
        }

        return result.text;
      })();

      try {
        return await Promise.race([transcriptionRequest, timeoutPromise]);
      } catch (error) {
        if (abortState.controller.signal.aborted) {
          throw new Error(
            abortState.reason === "timeout"
              ? VOICE_TRANSCRIPTION_TIMEOUT_MESSAGE
              : "Voice transcription was interrupted.",
          );
        }
        throw error;
      } finally {
        if (timeoutId !== undefined) {
          window.clearTimeout(timeoutId);
        }
        if (transcriptionAbortRef.current === abortState) {
          transcriptionAbortRef.current = null;
        }
      }
    },
    [
      authFetch,
      voiceInputAuthHeaders,
      voiceInputContext?.accessVersion,
      voiceInputContext?.scenarioId,
      voiceInputContext?.projectId,
      voiceInputContext?.selectedServerIds,
    ],
  );

  const handleRecordedAudio = useCallback(
    async (audioBlob: Blob): Promise<string> => {
      if (audioBlob.size === 0) {
        throw new Error("No audio was captured. Try recording again.");
      }

      return transcribeAudio(audioBlob);
    },
    [transcribeAudio],
  );

  const submitAudioForTranscription = useCallback(
    (audioBlob: Blob) => {
      setVoiceLimitRefusal(null);
      setVoiceInputError(null);
      setVoiceInputState("transcribing");
      const runId = transcriptionRunRef.current + 1;
      transcriptionRunRef.current = runId;
      const guardTimer = window.setTimeout(() => {
        if (!mountedRef.current || transcriptionRunRef.current !== runId) {
          return;
        }
        transcriptionRunRef.current += 1;
        transcriptionAbortRef.current?.controller.abort();
        transcriptionAbortRef.current = null;
        mediaRecorderRef.current = null;
        setVoiceInputError(VOICE_TRANSCRIPTION_TIMEOUT_MESSAGE);
        setVoiceInputState("idle");
      }, VOICE_TRANSCRIPTION_GUARD_MS);

      handleRecordedAudio(audioBlob)
        .then((transcript) => {
          if (!mountedRef.current || transcriptionRunRef.current !== runId) {
            return;
          }
          lastRecordedAudioRef.current = null;
          commitTranscriptToDraft(transcript);
        })
        .catch((error) => {
          if (!mountedRef.current || transcriptionRunRef.current !== runId) {
            return;
          }
          setVoiceInputError(
            error instanceof Error
              ? error.message
              : "Voice transcription failed.",
          );
        })
        .finally(() => {
          window.clearTimeout(guardTimer);
          if (!mountedRef.current || transcriptionRunRef.current !== runId) {
            return;
          }
          mediaRecorderRef.current = null;
          setVoiceInputState("idle");
        });
    },
    [commitTranscriptToDraft, handleRecordedAudio],
  );

  const handleRetryVoiceTranscription = useCallback(() => {
    const audioBlob = lastRecordedAudioRef.current;
    if (audioBlob && voiceInputState === "idle") {
      submitAudioForTranscription(audioBlob);
      return;
    }
    setVoiceLimitRefusal(null);
    setVoiceInputError(null);
  }, [submitAudioForTranscription, voiceInputState]);

  const finalizeRecordedAudio = useCallback(
    (recorder?: MediaRecorder | null) => {
      if (recordingFinalizedRef.current) return;
      recordingFinalizedRef.current = true;
      clearStopFallbackTimer();

      if (recordingStartedAtRef.current != null) {
        recordingDurationSecondsRef.current = Math.max(
          0,
          (Date.now() - recordingStartedAtRef.current) / 1000,
        );
        recordingStartedAtRef.current = null;
      }

      const chunks = recordedAudioChunksRef.current;
      recordedAudioChunksRef.current = [];
      stopAudioStream();

      if (!mountedRef.current) return;

      const audioBlob = new Blob(chunks, {
        type:
          recorder?.mimeType || recordingMimeTypeRef.current || "audio/webm",
      });
      lastRecordedAudioRef.current = audioBlob;
      submitAudioForTranscription(audioBlob);
    },
    [clearStopFallbackTimer, stopAudioStream, submitAudioForTranscription],
  );

  const startVoiceInput = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setVoiceInputError("Voice input is not supported in this browser.");
      return;
    }

    if (voiceBudgetExhausted) {
      setVoiceLimitRefusal(buildVoiceBudgetRefusal());
      setVoiceInputError("You've used today's voice budget.");
      return;
    }

    try {
      setVoiceInputError(null);
      setVoiceLimitRefusal(null);
      lastRecordedAudioRef.current = null;
      recordedAudioChunksRef.current = [];
      recordingFinalizedRef.current = false;
      clearStopFallbackTimer();
      clearRecordingCapTimer();

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioStreamRef.current = stream;

      const mimeType = getPreferredRecordingMimeType();
      recordingMimeTypeRef.current = mimeType || "audio/webm";
      const recorder = new MediaRecorder(
        stream,
        mimeType ? { mimeType } : undefined,
      );
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          recordedAudioChunksRef.current.push(event.data);
        }
      };

      recorder.onerror = () => {
        recordingFinalizedRef.current = true;
        clearStopFallbackTimer();
        clearRecordingCapTimer();
        stopAudioStream();
        mediaRecorderRef.current = null;
        recordedAudioChunksRef.current = [];
        if (!mountedRef.current) return;
        setVoiceInputState("idle");
        setVoiceInputError("Voice input recording failed. Try again.");
      };

      recorder.onstop = () => {
        finalizeRecordedAudio(recorder);
      };

      recorder.start(500);
      recordingStartedAtRef.current = Date.now();
      recordingDurationSecondsRef.current = 0;
      setVoiceInputState("recording");
      recordingCapTimerRef.current = setTimeout(() => {
        recordingCapTimerRef.current = null;
        if (mediaRecorderRef.current?.state === "recording") {
          try {
            mediaRecorderRef.current.stop();
          } catch {
            // Best-effort stop; the recorder may already be stopping from
            // another path (user click, unmount). Either way the onstop
            // handler runs finalize.
          }
        }
      }, voiceRecordingCapSeconds * 1000);
      track("chat_voice_input_recording_started", { location: "chat_input" });
    } catch (error) {
      stopAudioStream();
      mediaRecorderRef.current = null;
      setVoiceInputState("idle");
      setVoiceInputError(
        error instanceof Error ? error.message : "Could not start voice input.",
      );
    }
  }, [
    clearRecordingCapTimer,
    clearStopFallbackTimer,
    finalizeRecordedAudio,
    stopAudioStream,
    track,
    voiceBudgetExhausted,
    voiceRecordingCapSeconds,
  ]);

  const stopVoiceInput = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state !== "recording") return;

    setVoiceInputError(null);
    clearRecordingCapTimer();
    if (typeof recorder.requestData === "function") {
      try {
        recorder.requestData();
      } catch {
        // Some browser implementations throw if data is already queued.
      }
    }
    try {
      stopFallbackTimerRef.current = setTimeout(() => {
        finalizeRecordedAudio(recorder);
      }, 1500);
      recorder.stop();
      setVoiceInputState("transcribing");
    } catch (error) {
      clearStopFallbackTimer();
      stopAudioStream();
      mediaRecorderRef.current = null;
      setVoiceInputState("idle");
      setVoiceInputError(
        error instanceof Error ? error.message : "Could not stop voice input.",
      );
      return;
    }
    track("chat_voice_input_recording_stopped", { location: "chat_input" });
  }, [
    clearRecordingCapTimer,
    clearStopFallbackTimer,
    finalizeRecordedAudio,
    stopAudioStream,
    track,
  ]);

  const cancelVoiceInput = useCallback(() => {
    const recorder = mediaRecorderRef.current;

    transcriptionRunRef.current += 1;
    transcriptionAbortRef.current?.controller.abort();
    transcriptionAbortRef.current = null;
    recordingFinalizedRef.current = true;
    clearStopFallbackTimer();
    clearRecordingCapTimer();
    recordedAudioChunksRef.current = [];

    if (recorder?.state === "recording") {
      try {
        recorder.stop();
      } catch {
        // The recording is being discarded, so failing to stop is non-fatal.
      }
    }

    stopAudioStream();
    mediaRecorderRef.current = null;
    setVoiceInputError(null);
    setVoiceInputState("idle");
    track("chat_voice_input_recording_canceled", { location: "chat_input" });
  }, [clearRecordingCapTimer, clearStopFallbackTimer, stopAudioStream, track]);

  useEffect(() => {
    if (voiceInputState !== "transcribing") return;

    const timeout = window.setTimeout(() => {
      transcriptionRunRef.current += 1;
      transcriptionAbortRef.current?.controller.abort();
      transcriptionAbortRef.current = null;
      recordingFinalizedRef.current = true;
      clearStopFallbackTimer();
      stopAudioStream();
      mediaRecorderRef.current = null;
      recordedAudioChunksRef.current = [];
      if (!mountedRef.current) return;
      setVoiceInputError(VOICE_TRANSCRIPTION_TIMEOUT_MESSAGE);
      setVoiceInputState("idle");
    }, VOICE_TRANSCRIPTION_GUARD_MS);

    return () => window.clearTimeout(timeout);
  }, [clearStopFallbackTimer, stopAudioStream, voiceInputState]);

  const handleVoiceInputClick = useCallback(() => {
    if (voiceInputState === "recording") {
      stopVoiceInput();
      return;
    }

    void startVoiceInput();
  }, [startVoiceInput, stopVoiceInput, voiceInputState]);

  const onSkillSelected = useCallback(
    (skillResult: SkillResult) => {
      onChangeSkillResults((current) => [...current, skillResult]);
      removeSlashTrigger();
    },
    [onChangeSkillResults, removeSlashTrigger],
  );

  const removeSkillResult = (index: number) => {
    onChangeSkillResults(skillResults.filter((_, i) => i !== index));
  };

  // Check if there are any results (prompts, skills, or files) selected
  const hasResults =
    mcpPromptResults.length > 0 ||
    skillResults.length > 0 ||
    fileAttachments.length > 0 ||
    contextAttachments.length > 0 ||
    !!scopedMention;
  const effectiveSelectedModels =
    selectedModels && selectedModels.length > 0
      ? selectedModels
      : [currentModel];
  const hideContextPopover = multiModelEnabled;
  const contextPopoverVisible = showContextPopover ?? !minimalMode;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const currentCaretIndex = event.currentTarget.selectionStart;
    const mentionHere = mentionAt(currentCaretIndex);
    if (
      (isMCPPromptsRequested(value, currentCaretIndex) || mentionHere) &&
      ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)
    ) {
      event.preventDefault();
      if (event.key === "Escape" && mentionHere) {
        dismissMention(currentCaretIndex);
        return;
      }
      setMcpPromptPopoverKeyTrigger(event.key);
      return;
    }

    // Up/Down through your own past messages (BB-183). AFTER the prompts
    // popover, which owns the arrows while it is open, and never with a
    // modifier held: Shift+Up selects, and the rest belong to the OS.
    //
    // Not while the composer is disabled, and NOT while the mic is open. While
    // recording, the box shows "Listening..." and `value` holds the draft
    // underneath it — a recall there would measure the caret against one
    // string, test it against another, and overwrite a draft nobody can see.
    // The textarea's own `onChange` already refuses writes in that state; this
    // path reaches `onChange` directly, so it has to refuse them too.
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !disabled &&
      voiceInputState === "idle" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.nativeEvent.isComposing
    ) {
      const older = event.key === "ArrowUp";
      const atEdge = older
        ? caretIsOnFirstLine(value, currentCaretIndex)
        : caretIsOnLastLine(value, currentCaretIndex);
      if (atEdge) {
        const next = navigateInputHistory({
          direction: older ? "older" : "newer",
          entries: inputHistory,
          value,
          navigation: historyNavigationRef.current,
        });
        if (next) {
          event.preventDefault();
          historyNavigationRef.current = next.navigation;
          if (next.value !== value) {
            change(next.value);
            // Land the caret at the end of the recalled text, where a terminal
            // leaves it — the next thing anyone does is keep typing. After the
            // controlled re-render, hence the frame.
            const textarea = event.currentTarget;
            requestAnimationFrame(() => {
              const end = textarea.value.length;
              textarea.setSelectionRange(end, end);
              // Mirrored into state like every other programmatic caret move
              // here: `caretIndex` is what the `/`-prompt and skill detection
              // slice the value on, and leaving it behind would have them read
              // a recalled message against the caret of the one before it.
              setCaretIndex(end);
            });
          }
          return;
        }
      }
    }

    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      const trimmed = value.trim();
      event.preventDefault();
      if (
        (!trimmed && !hasResults) ||
        disabled ||
        submitDisabled ||
        isLoading ||
        isSubmitting ||
        canStop ||
        // While recording/transcribing the textarea shows a placeholder but
        // `value` still holds the draft — don't let Enter submit it behind the
        // voice UI (and leave the mic open).
        voiceInputState !== "idle"
      ) {
        return;
      }
      formRef.current?.requestSubmit();
    }
  };

  const renderResultCards = () => {
    if (!hasResults) return null;
    return (
      <div className="px-4 pt-1 pb-0.5">
        <div className="flex flex-wrap gap-1.5">
          {scopedMention && (
            <span
              data-testid="mention-plugin-pill"
              className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/50 py-1 pl-2 pr-1 text-xs"
            >
              <PluginServerIcon
                serverName={scopedMention.plugin.name}
                pluginIcons={scopedMention.plugin.icons}
                serverIcons={scopedMention.plugin.serverIcons}
              />
              <span className="max-w-48 truncate font-medium">
                {scopedMention.plugin.name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-5 shrink-0"
                aria-label={`Stop searching ${scopedMention.plugin.name}`}
                onClick={() => setMentionScope(null)}
              >
                <X className="size-3" />
              </Button>
            </span>
          )}
          <ContextAttachmentList attachments={contextAttachments} />
          {mcpPromptResults.map((mcpPromptResult, index) => (
            <MCPPromptResultCard
              key={`prompt-${index}`}
              mcpPromptResult={mcpPromptResult}
              onRemove={() => removeMCPPromptResult(index)}
            />
          ))}
          {skillResults.map((skillResult, index) => (
            <SkillResultCard
              key={`skill-${index}`}
              skillResult={skillResult}
              skillsSource={skillsSource}
              onRemove={() => removeSkillResult(index)}
              onUpdate={(updatedSkill) =>
                onChangeSkillResults((current) =>
                  current.map((skill) =>
                    skill === skillResult ? updatedSkill : skill,
                  ),
                )
              }
            />
          ))}
        </div>
      </div>
    );
  };

  const renderFileAttachmentCards = () => {
    if (fileAttachments.length === 0) return null;
    return (
      <div className="px-4 pt-1 pb-0.5">
        <div className="flex flex-wrap gap-1.5">
          {fileAttachments.map((attachment) => (
            <FileAttachmentCard
              key={attachment.id}
              attachment={attachment}
              onRemove={() => removeFileAttachment(attachment.id)}
            />
          ))}
        </div>
      </div>
    );
  };

  const composerHostStyle =
    sharedClientComposer && terminalPresentation ? null : scenarioHostStyle;
  const scenarioHostFamily = getScenarioHostFamily(composerHostStyle);
  const terminal = sharedClientComposer ? undefined : terminalPresentation;
  const composerClasses = hostComposerClasses(
    composerHostStyle,
    isDarkScenarioTheme,
    terminal?.variant,
  );
  const activeSubmitButtonClasses =
    scenarioHostFamily === "chatgpt"
      ? isDarkScenarioTheme
        ? "bg-[#f4f4f4] text-[#1f1f1f] hover:bg-[#e8e8e8]"
        : "bg-[#1f1f1f] text-white hover:bg-[#303030]"
      : scenarioHostFamily === "claude"
      ? isDarkScenarioTheme
        ? "bg-[#d07b53] text-[#fff7f0] hover:bg-[#c06f49]"
        : "bg-[#e27d47] text-white hover:bg-[#d16f3d]"
      : "bg-primary text-primary-foreground hover:bg-primary/90";
  const inactiveSubmitButtonClasses =
    scenarioHostFamily === "chatgpt"
      ? isDarkScenarioTheme
        ? "bg-[#3a3a3a] text-[#8a8a8a] cursor-not-allowed"
        : "bg-[#e7e7e7] text-[#9b9b9b] cursor-not-allowed"
      : scenarioHostFamily === "claude"
      ? isDarkScenarioTheme
        ? "bg-[#45413b] text-[#8d857a] cursor-not-allowed"
        : "bg-[#ebe5dc] text-[#b6ada0] cursor-not-allowed"
      : "bg-muted text-muted-foreground cursor-not-allowed";
  const voiceInputButtonLabel =
    voiceInputState === "recording"
      ? "Stop recording voice input"
      : "Start voice input";
  const voiceInputTooltip =
    voiceInputState === "recording"
      ? "Stop and transcribe"
      : voiceInputState === "transcribing"
      ? "Transcribing recording"
      : voiceBudgetExhausted
      ? "Out of voice budget for today"
      : "Voice input";
  const voiceInputDisabled =
    voiceInputState === "transcribing" ||
    (voiceInputState === "idle" &&
      (disabled || isLoading || voiceBudgetExhausted));
  const textareaDisplayValue =
    voiceInputState === "recording" ? "Listening..." : value;

  return (
    <>
      {creditBalance?.platformPaidFallback && (
        <p role="status" className="px-2 py-1 text-sm text-muted-foreground">
          MCPJam&apos;s shared free allowance is unavailable; this chat is using
          your credits.
        </p>
      )}
      {formWorkspaceId ? (
        <div
          data-testid="composer-form-region"
          hidden={!formCardActive}
          className={cn("w-full", className)}
        >
          <ComposerFormStatus forms={pendingForms} />
          <div
            ref={formSlotRef}
            data-testid="composer-form-slot"
            className={cn("w-full min-w-0 overflow-hidden", composerClasses)}
          />
        </div>
      ) : null}
      <form
        ref={formRef}
        hidden={formCardActive}
        className={cn("w-full", className)}
        onSubmit={(event) => {
          if (canStop) { event.preventDefault(); return; }
          onSubmit(event);
        }}
      >
        <div
          ref={containerRef}
          data-testid="chat-input-composer"
          className={cn(
            "relative flex w-full flex-col px-2 pt-2 pb-2",
            isFileDragActive &&
              "ring-2 ring-primary/45 ring-offset-2 ring-offset-background",
            composerClasses,
          )}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {isFileDragActive && (
            <div
              className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] bg-background/85 px-4 text-center text-sm font-medium text-foreground shadow-inner backdrop-blur-sm"
              role="status"
              aria-live="polite"
            >
              {DROP_OVERLAY_TEXT}
            </div>
          )}

          {notice}

          <PromptsPopover
            mentions={
              mentions && openMention
                ? {
                    composer: {
                      ...mentions,
                      select: (selection, range) => {
                        mentions.select(selection, range);
                        setMentionScope(null);
                        change(
                          value.slice(0, range.start) + value.slice(range.end),
                        );
                        setCaretIndex(range.start);
                        requestAnimationFrame(() => {
                          textareaRef.current?.focus();
                          textareaRef.current?.setSelectionRange(
                            range.start,
                            range.start,
                          );
                        });
                      },
                    },
                    token: openMention.token,
                    scopedTo: scopedMention?.plugin ?? null,
                    onPickPlugin: pickMentionPlugin,
                    onDismiss: () => dismissMention(caretIndex),
                  }
                : undefined
            }
            anchor={caret}
            selectedServers={selectedServers}
            onPromptSelected={onMCPPromptSelected}
            onSkillSelected={onSkillSelected}
            actionTrigger={mcpPromptPopoverKeyTrigger}
            setActionTrigger={setMcpPromptPopoverKeyTrigger}
            value={value}
            caretIndex={caretIndex}
            minimalMode={minimalMode}
            skillsSource={skillsSource}
            // Skills over MCP (SEP-2640): the selected servers ARE the
            // candidate providers. `connected: true` because a server only
            // reaches `selectedServers` once it is attached to this turn; the
            // API still answers `support.active: false` for any connection
            // where the extension is not mutually declared, so a
            // non-declaring server contributes nothing either way.
            mcpServers={serverSkillProviders}
            {...(skillsSource?.kind === "cloud"
              ? { projectId: skillsSource.projectId }
              : {})}
          />

          {minimalMode &&
          scenarioAttachableServers &&
          scenarioAttachableServers.length > 0 &&
          onAttachScenarioServer ? (
            <div className="flex flex-wrap items-center gap-2 px-4 pb-1 pt-0.5">
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1 rounded-full border-dashed px-3 text-xs"
                    disabled={disabled}
                    aria-label="Add optional server"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add server
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-72 p-1" align="start">
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">
                    Connect an optional server. You may be asked to authorize.
                  </p>
                  <div className="max-h-48 overflow-y-auto">
                    {scenarioAttachableServers.map((s) => (
                      <button
                        key={s.serverId}
                        type="button"
                        className="flex w-full items-center justify-between rounded-md px-2 py-2 text-left text-sm hover:bg-muted/80"
                        onClick={() => onAttachScenarioServer(s.serverId)}
                      >
                        <span className="truncate font-medium">
                          {s.serverName}
                        </span>
                        {s.useOAuth ? (
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            OAuth
                          </span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          ) : null}

          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={getFileInputAccept()}
            onChange={handleFileInputChange}
            className="hidden"
            aria-hidden="true"
          />

          {/* File Attachment Cards */}
          {renderFileAttachmentCards()}

          {/* MCP Prompts and Skills Cards */}
          {renderResultCards()}

          {/* File validation error */}
          {fileError && (
            <div className="px-4 py-1">
              <p className="text-xs text-destructive whitespace-pre-line">
                {fileError}
              </p>
            </div>
          )}

          {voiceLimitRefusal ? (
            <div className="px-4 py-1" role="status" aria-live="polite">
              {renderVoiceLimitNotice
                ? renderVoiceLimitNotice({
                    refusal: voiceLimitRefusal,
                    onRetry: handleRetryVoiceTranscription,
                  })
                : (() => {
                    const presentation = resolveLimitPresentation(
                      voiceLimitRefusal,
                      {
                        plan: "free",
                        role: "owner",
                        activity: "playground",
                      },
                    );
                    return (
                      <Alert variant="warning" className="p-3">
                        <div className="space-y-1">
                          <p className="text-sm font-medium">
                            {presentation.title}
                          </p>
                          {presentation.whatHappened ? (
                            <p className="text-xs text-muted-foreground">
                              {presentation.whatHappened}
                            </p>
                          ) : null}
                          {presentation.primaryMove?.action ===
                          "retry_after_wait" ? (
                            <CooldownRetryButton
                              retryAfterMs={
                                voiceLimitRefusal.facts?.retryAfterMs ?? 0
                              }
                              onRetry={handleRetryVoiceTranscription}
                            />
                          ) : null}
                        </div>
                      </Alert>
                    );
                  })()}
            </div>
          ) : voiceInputError ? (
            <div className="px-4 py-1" role="status" aria-live="polite">
              <p className="text-xs text-destructive">{voiceInputError}</p>
            </div>
          ) : null}

          {!voiceInputError &&
            voiceInputState === "recording" &&
            voiceBudgetWarning && (
              <div className="px-4 py-1" role="status" aria-live="polite">
                <p className="text-xs text-muted-foreground">
                  {voiceBudgetWarning}
                </p>
              </div>
            )}

          <div className={terminal ? "relative" : "contents"}>
            {terminal && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-2 top-2 font-mono text-[13px] leading-5 text-muted-foreground"
              >
                {terminal.prompt}
              </span>
            )}
            <TextareaAutosize
              ref={textareaRef}
              data-chat-composer-input=""
              value={textareaDisplayValue}
              onChange={(e) => {
                if (voiceInputState !== "idle") return;
                change(e.target.value);
                setCaretIndex(e.target.selectionStart);
              }}
              onPaste={handlePaste}
              onKeyDown={handleKeyDown}
              onKeyUp={(e) => setCaretIndex(e.currentTarget.selectionStart)}
              placeholder={placeholder}
              disabled={disabled && voiceInputState === "idle"}
              readOnly={disabled || voiceInputState !== "idle"}
              minRows={terminal ? 1 : 2}
              maxRows={4}
              className={cn(
                "w-full resize-none overflow-y-auto overscroll-contain border-none bg-transparent dark:bg-transparent",
                "pt-2 text-foreground placeholder:text-muted-foreground/70",
                terminal
                  ? "min-h-0 pb-2 pl-7 pr-2 font-mono text-[13px] leading-5 md:text-[13px]"
                  : "min-h-[64px] px-4 pb-3 text-base",
                "outline-none focus-visible:outline-none focus-visible:ring-0 shadow-none focus-visible:shadow-none",
                voiceInputState === "recording" && "italic text-muted-foreground",
                disabled ? "cursor-not-allowed text-muted-foreground" : "",
              )}
              autoFocus={!disabled}
            />
          </div>

          <div className="@container/toolbar flex items-center justify-between gap-2 px-2 min-w-0">
            <div className="flex items-center gap-1 min-w-0 flex-shrink overflow-hidden">
              {appNavigation}
              {!minimalMode && (
                <Popover
                  open={plusPopoverOpen}
                  onOpenChange={handlePlusPopoverOpenChange}
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 rounded-full"
                          disabled={disabled}
                          aria-label="Options"
                        >
                          <Plus className="h-4 w-4" />
                        </Button>
                      </PopoverTrigger>
                    </TooltipTrigger>
                    <TooltipContent>Options</TooltipContent>
                  </Tooltip>
                  <PopoverContent
                    className="w-72 p-0"
                    align="start"
                    side="top"
                    sideOffset={8}
                  >
                    {hasServerOptions && (
                      <div className="px-1 pt-1 pb-0">
                        <p className="px-2 py-1.5 text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                          {isEnvironmentServerMode
                            ? "Environment servers"
                            : "Servers"}
                        </p>
                        {hasSearchableServers && (
                          <div className="px-2 pb-1.5">
                            <SearchInput
                              value={serverSearchQuery}
                              onValueChange={setServerSearchQuery}
                              placeholder="Search servers…"
                            />
                          </div>
                        )}
                        {isEnvironmentServerMode && (
                          <>
                            <p className="px-2 pb-1.5 text-[11px] text-muted-foreground">
                              Connected automatically on every message.
                            </p>
                            {environmentServersOverridden && (
                              <div className="flex items-center gap-1.5 px-2 pb-1.5">
                                <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400">
                                  Modified
                                </span>
                                {onResetEnvironmentServers && (
                                  <button
                                    type="button"
                                    onClick={onResetEnvironmentServers}
                                    // Same mid-turn lock as the toggles below.
                                    disabled={isLoading}
                                    className="text-[11px] text-primary underline-offset-4 hover:underline disabled:opacity-60"
                                  >
                                    Reset to environment
                                  </button>
                                )}
                              </div>
                            )}
                            <div className="max-h-48 overflow-y-auto">
                              {filteredEnvironmentServers.map((server) => (
                                <div
                                  key={server.serverId}
                                  className="flex items-center justify-between gap-2 rounded-md px-2 py-2 hover:bg-muted/60"
                                >
                                  <div className="flex flex-1 items-center gap-2 min-w-0">
                                    <div
                                      className={cn(
                                        "w-2 h-2 rounded-full shrink-0",
                                        server.enabled
                                          ? "bg-green-500 dark:bg-green-400"
                                          : "bg-muted-foreground",
                                      )}
                                    />
                                    <span
                                      className={cn(
                                        "min-w-0 text-sm font-medium truncate",
                                        !server.enabled &&
                                          "text-muted-foreground",
                                      )}
                                    >
                                      {server.name}
                                    </span>
                                    {server.source === "plugin" && (
                                      <span className="text-[10px] text-muted-foreground shrink-0 uppercase">
                                        plugin
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center shrink-0">
                                    <Switch
                                      checked={server.enabled}
                                      onCheckedChange={(next) =>
                                        onEnvironmentServerToggle?.(
                                          server.serverId,
                                          next === true,
                                        )
                                      }
                                      // Locked while a turn is in flight —
                                      // the same guard the header section
                                      // applied before these controls moved:
                                      // the running turn keeps its resolved
                                      // set, so a mid-stream flip would only
                                      // change NEXT turn while looking like
                                      // it changed this one.
                                      disabled={isLoading}
                                      aria-label={`Include ${server.name}`}
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          </>
                        )}
                        {!isEnvironmentServerMode &&
                          filteredServerEntries.length > 0 && (
                            <div className="max-h-48 overflow-y-auto">
                              {filteredServerEntries.map(([name, server]) => {
                                  const isConnected =
                                    server.connectionStatus === "connected";
                                  const isConnecting =
                                    server.connectionStatus === "connecting";
                                  const isFailed =
                                    server.connectionStatus === "failed";
                                  const statusColor = isConnected
                                    ? "bg-green-500 dark:bg-green-400"
                                    : isConnecting
                                    ? "bg-yellow-500 dark:bg-yellow-400 animate-pulse"
                                    : isFailed
                                    ? "bg-red-500 dark:bg-red-400"
                                    : "bg-muted-foreground";

                                  return (
                                    <div
                                      key={name}
                                      className="flex items-center justify-between gap-2 rounded-md px-2 py-2 hover:bg-muted/60"
                                    >
                                      <div className="flex flex-1 items-center gap-2 min-w-0">
                                        <div
                                          className={cn(
                                            "w-2 h-2 rounded-full shrink-0",
                                            statusColor,
                                          )}
                                        />
                                        <span
                                          className={cn(
                                            "min-w-0 text-sm font-medium truncate",
                                            !isConnected &&
                                              !isConnecting &&
                                              "text-muted-foreground",
                                          )}
                                        >
                                          {name}
                                        </span>
                                        <span className="text-[10px] text-muted-foreground shrink-0">
                                          {server.config.command
                                            ? "STDIO"
                                            : "HTTP"}
                                        </span>
                                      </div>
                                      <div className="flex items-center shrink-0">
                                        {isConnecting ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                                        ) : isConnected ? (
                                          // Connectivity is the source of truth:
                                          // a connected server is "on", and
                                          // toggling off disconnects it.
                                          <Switch
                                            checked={true}
                                            onCheckedChange={() =>
                                              onDisconnectServer?.(name)
                                            }
                                          />
                                        ) : (
                                          <button
                                            type="button"
                                            className="text-xs font-medium text-primary hover:text-primary/80 transition-colors cursor-pointer px-1.5 py-0.5 rounded hover:bg-primary/5"
                                            onClick={() => {
                                              onReconnectServer?.(name).catch(
                                                () => {},
                                              );
                                            }}
                                          >
                                            {isFailed ? "Retry" : "Connect"}
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                            </div>
                          )}
                        {!isEnvironmentServerMode &&
                          filteredPluginServerRows.length > 0 && (
                            <div data-testid="composer-plugin-servers">
                              {filteredPluginServerRows.map((server) => (
                                <div
                                  key={server.serverId}
                                  className="flex items-center justify-between gap-2 rounded-md px-2 py-2"
                                  data-testid="composer-plugin-server-row"
                                >
                                  <div className="flex flex-1 items-center gap-2 min-w-0">
                                    <div className="w-2 h-2 rounded-full shrink-0 bg-success" />
                                    <span className="min-w-0 text-sm font-medium truncate">
                                      {server.name}
                                    </span>
                                    <span className="min-w-0 max-w-[45%] truncate text-[10px] text-muted-foreground">
                                      {server.pluginLabel}
                                    </span>
                                  </div>
                                  <div
                                    className="flex items-center shrink-0"
                                    title={`Added by ${server.pluginLabel} on every message`}
                                  >
                                    <Switch
                                      checked
                                      disabled
                                      aria-label={`${server.name} is added by ${server.pluginLabel}`}
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        {hasNoMatchingServers && (
                          <p className="px-2 py-2 text-xs text-muted-foreground">
                            No servers match your search.
                          </p>
                        )}
                        {!isEnvironmentServerMode && onAddServer && AddServer && (
                          <button
                            type="button"
                            className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer"
                            onClick={() => {
                              handlePlusPopoverOpenChange(false);
                              setAddServerModalOpen(true);
                            }}
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Add server
                          </button>
                        )}
                      </div>
                    )}

                    <div
                      className={cn(
                        "px-1 pb-1",
                        (isEnvironmentServerMode
                          ? environmentSectionVisible
                          : (allServerConfigs &&
                              Object.keys(allServerConfigs).length > 0) ||
                            pluginServerRows.length > 0) &&
                          "border-t border-border mt-1 pt-1",
                      )}
                    >
                      {onChangeFileAttachments && (
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted/60 cursor-pointer"
                          onClick={() => {
                            track("chat_attachment_button_clicked", {
                              location: "chat_input",
                            });
                            handlePlusPopoverOpenChange(false);
                            openFilePicker();
                          }}
                        >
                          <Paperclip className="h-4 w-4 text-muted-foreground" />
                          Attach files
                        </button>
                      )}

                      {!hideExecutionControls && SystemPrompt && <button
                        type="button"
                        className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted/60 cursor-pointer"
                        onClick={() => {
                          handlePlusPopoverOpenChange(false);
                          setSystemPromptOpen(true);
                        }}
                      >
                        <Settings2 className="h-4 w-4 text-muted-foreground" />
                        System Prompt & Temperature
                      </button>}

                      {!hideExecutionControls &&
                        onRequireToolApprovalChange &&
                        devtools?.has("tool-approval-switch") && (
                        <div className="rounded-md px-2 py-2 hover:bg-muted/60">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-sm">
                              <ShieldCheck className="h-4 w-4 text-muted-foreground" />
                              Tool Approval
                            </div>
                            <Switch
                              checked={requireToolApproval}
                              onCheckedChange={(checked) =>
                                onRequireToolApprovalChange(checked)
                              }
                            />
                          </div>
                        </div>
                      )}

                      {showHostStyleSelectorControl &&
                        selectorHostStyle &&
                        ClientStylePills && (
                        <div className="mt-1 border-t border-border/70 px-2 py-[5px]">
                          <div className="flex items-center justify-between gap-2">
                            <p className="shrink-0 text-[9px] font-medium text-muted-foreground uppercase tracking-[0.18em]">
                              Client Style
                            </p>
                            <ClientStylePills
                              className="w-[164px] shrink-0"
                              value={selectorHostStyle}
                              onValueChange={(nextStyle) =>
                                onHostStyleChange?.(nextStyle)
                              }
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
              {!minimalMode && clientSelector && ClientChip ? (
                // No `onModelSelectorOpenChange`: that freezes the single vs
                // Compare layout while open, so the first ticked client
                // showed no panes until the popover closed. The selector
                // stays open across the remount itself.
                <ClientChip
                  {...clientSelector}
                  isLoading={isLoading}
                  themeMode={resolvedThemeMode}
                  modalThemeMode={globalThemeMode}
                />
              ) : null}
              {!minimalMode && executionTarget ? (
                <ExecutionTargetChip {...executionTarget} />
              ) : null}
              {!minimalMode && !hideExecutionControls && (
                <ModelSelector
                  platformPaidFallback={creditBalance?.platformPaidFallback}
                  currentModel={currentModel}
                  availableModels={availableModels}
                  onModelChange={onModelChange}
                  onOpenChange={onModelSelectorOpenChange}
                  isLoading={isLoading}
                  hasMessages={hasMessages}
                  enableMultiModel={
                    enableMultiModel && devtools?.has("compare")
                  }
                  multiModelEnabled={multiModelEnabled}
                  selectedModels={effectiveSelectedModels}
                  onSelectedModelsChange={onSelectedModelsChange}
                  onMultiModelEnabledChange={onMultiModelEnabledChange}
                  respondToProviderTabIntent
                  onManageOrgProviders={onManageOrgProviders}
                  onAddProvider={null}
                  harnessScope={harnessScope}
                  requireOrgKeys={requireOrgKeys}
                  {...modelEfforts}
                  // Servers attached means the turn can call tools.
                  workload={
                    (selectedServers?.length ?? 0) > 0 ? "mcpChat" : "chat"
                  }
                />
              )}
              {!minimalMode && !hideExecutionControls && !multiModelEnabled && onReasoningEffortChange ? (
                <EffortControl
                  variant="inline"
                  options={reasoningEffortLevels ?? []}
                  value={reasoningEffort}
                  defaultLevel={reasoningEffortDefaultForRow(currentModel)}
                  onChange={onReasoningEffortChange}
                  disabled={isLoading}
                  disabledReason="Reasoning effort can't change while a reply is streaming"
                />
              ) : null}
            </div>

            <div className="flex items-center gap-2 flex-shrink-0">
              {(voiceInputState === "recording" ||
                voiceInputState === "transcribing") && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-[34px] rounded-full text-muted-foreground shadow-none hover:bg-transparent hover:text-muted-foreground"
                      aria-label="Cancel voice input"
                      onClick={cancelVoiceInput}
                    >
                      <X size={18} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Cancel voice input</TooltipContent>
                </Tooltip>
              )}

              {voiceInputState === "recording" && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      className={cn(
                        "size-[34px] rounded-full transition-colors shadow-none",
                        activeSubmitButtonClasses,
                      )}
                      aria-label="Stop recording voice input"
                      onClick={stopVoiceInput}
                    >
                      <ArrowUp size={16} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Stop and transcribe</TooltipContent>
                </Tooltip>
              )}
              {voiceInputState === "idle" && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-[34px] rounded-full transition-colors shadow-none"
                      aria-label={voiceInputButtonLabel}
                      disabled={voiceInputDisabled}
                      onClick={handleVoiceInputClick}
                    >
                      <Mic size={16} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{voiceInputTooltip}</TooltipContent>
                </Tooltip>
              )}
              {voiceInputState === "idle" &&
                contextPopoverVisible &&
                !hideContextPopover &&
                TokenPopover && (
                  <TokenPopover
                    tokenUsage={tokenUsage}
                    modelId={`${currentModel.id}`}
                    selectedServers={selectedServers}
                    mcpToolsTokenCount={mcpToolsTokenCount}
                    mcpToolsTokenCountErrors={mcpToolsTokenCountErrors}
                    mcpToolsTokenCountLoading={mcpToolsTokenCountLoading}
                    connectedOrConnectingServerConfigs={
                      connectedOrConnectingServerConfigs
                    }
                    systemPromptTokenCount={systemPromptTokenCount}
                    systemPromptTokenCountLoading={
                      systemPromptTokenCountLoading
                    }
                    hasMessages={hasMessages}
                  />
                )}
              {voiceInputState === "transcribing" ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      className={cn(
                        "size-[34px] rounded-full transition-colors shadow-none",
                        inactiveSubmitButtonClasses,
                      )}
                      aria-label="Transcribing recording"
                      disabled
                    >
                      <Loader2 size={16} className="animate-spin" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Transcribing recording…</TooltipContent>
                </Tooltip>
              ) : (
                voiceInputState !== "recording" &&
                (isLoading || canStop ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        size="icon"
                        variant="secondary"
                        className="size-[34px] rounded-full transition-colors"
                        aria-label="Stop generating"
                        onClick={() => stop()}
                      >
                        <Square size={16} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Stop generating</TooltipContent>
                  </Tooltip>
                ) : isSubmitting ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        size="icon"
                        className={cn(
                          "size-[34px] rounded-full transition-colors shadow-none",
                          activeSubmitButtonClasses,
                        )}
                        aria-label="Cancel sending"
                        disabled={!onCancelSubmit}
                        onClick={() => {
                          onCancelSubmit?.();
                          textareaRef.current?.focus();
                        }}
                      >
                        <CancelSendingIcon />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Cancel sending</TooltipContent>
                  </Tooltip>
                ) : (
                  <DisabledReasonTooltip
                    reason={submitDisabledReason}
                    fallback="Send message"
                  >
                    <Button
                      type="submit"
                      size="icon"
                      aria-label="Send message"
                      className={cn(
                        "size-[34px] rounded-full transition-colors shadow-none",
                        (value.trim() || hasResults) &&
                          !disabled &&
                          !submitDisabled
                          ? activeSubmitButtonClasses
                          : inactiveSubmitButtonClasses,
                        pulseSubmit && "animate-onboarding-pulse",
                      )}
                      disabled={
                        (!value.trim() && !hasResults) ||
                        disabled ||
                        submitDisabled
                      }
                    >
                      <ArrowUp size={16} />
                    </Button>
                  </DisabledReasonTooltip>
                ))
              )}
            </div>
          </div>
        </div>
      </form>

      {onAddServer && AddServer && (
        <AddServer
          isOpen={addServerModalOpen}
          onClose={() => setAddServerModalOpen(false)}
          onSubmit={(formData) => {
            onAddServer(formData);
            setAddServerModalOpen(false);
          }}
        />
      )}

      {!minimalMode && !hideExecutionControls && SystemPrompt && (
        <SystemPrompt
          systemPrompt={systemPrompt || DEFAULT_SYSTEM_PROMPT}
          onSystemPromptChange={onSystemPromptChange}
          temperature={temperature}
          onTemperatureChange={onTemperatureChange}
          reasoningEffort={reasoningEffort}
          isLoading={isLoading}
          hasMessages={hasMessages}
          onResetChat={onResetChat}
          currentModel={currentModel}
          multiModelEnabled={multiModelEnabled}
          selectedModels={effectiveSelectedModels}
          open={systemPromptOpen}
          onOpenChange={setSystemPromptOpen}
        />
      )}
    </>
  );
}
