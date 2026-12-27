import {
  resolveManagedElicitation,
  resolveManagedElicitationOwner,
} from "../../routes/mcp/elicitation.js";
import type { UIMessageChunk } from "ai";
import { logger } from "../../utils/logger.js";
import { HostedElicitationBridge } from "../../routes/web/hosted-elicitation.js";
import {
  LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE,
  LOCAL_PLAYGROUND_MRTR_VERSION,
  type LocalPlaygroundElicitationEvent,
} from "../../../shared/local-playground-elicitation.js";
import {
  HOSTED_ELICITATION_VERSION,
  HOSTED_HARNESS_INPUT_VERSION,
  HOSTED_PLAYGROUND_FORM_CONSUMER_VERSION,
} from "../../../shared/hosted-elicitation.js";
import {
  HOSTED_MRTR_VERSION,
  parseMrtrChatResumeRequest,
} from "../../../shared/mrtr-continuation.js";
import { pluginModelMrtrEnabled } from "../../routes/web/chat-v2-plugin-forms.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { hasServiceCredential } from "../service-credential.js";
import type { TurnResources } from "./resources.js";
import { collectManagedMrtrForms } from "./managed-mrtr-forms.js";
import { HOSTED_MODE } from "../../config.js";
import type { resolveManagedTurnSetup } from "./managed-setup.js";

type ManagedSetup = Extract<
  Awaited<ReturnType<typeof resolveManagedTurnSetup>>,
  { value: unknown }
>["value"];

export function resolveManagedHarnessInputGate(
  rawBody: Record<string, unknown>,
  setup: Pick<
    ManagedSetup,
    | "executionTarget"
    | "hostedBody"
    | "isHostAuthoritative"
    | "resolvedExecution"
    | "surface"
    | "turnMode"
    | "turnRail"
  >,
  guest: boolean,
) {
  const hostedHarnessInput =
    rawBody.hostedHarnessInputVersion === HOSTED_HARNESS_INPUT_VERSION &&
    (setup.turnRail === "hosted" || setup.turnRail === "org");
  const { agentLoop, harness } = setup.resolvedExecution;
  const playgroundFormConsumer =
    HOSTED_MODE &&
    hostedHarnessInput &&
    setup.turnMode === "interactive" &&
    setup.surface === undefined &&
    !guest &&
    !!setup.hostedBody.projectId &&
    !!setup.hostedBody.chatSessionId &&
    !agentLoop &&
    rawBody.hostedPlaygroundFormConsumerVersion ===
      HOSTED_PLAYGROUND_FORM_CONSUMER_VERSION;
  // Direct Compare panes share the request builder, not the saved client's capabilities.
  const hostOwnsElicitation =
    setup.isHostAuthoritative ||
    (playgroundFormConsumer &&
      setup.executionTarget.kind === "host" &&
      (harness === "claude-code" ||
        harness === "opencode" ||
        harness === "codex"));
  return { hostedHarnessInput, playgroundFormConsumer, hostOwnsElicitation };
}

type ManagedElicitationOptions = Omit<
  Parameters<typeof resolveManagedElicitation>[0],
  "owner"
> & {
  rawBody: Record<string, unknown>;
  hostedChatSessionId: unknown;
};

export function resolveManagedMrtrRouting(
  rawBody: Record<string, unknown>,
  options: {
    usesMcpjamModel: boolean;
    inProcessTools: boolean;
    localIngress: boolean;
    interactive: boolean;
    standardForms: boolean;
    pluginWorkspace: boolean;
    pluginForms?: boolean;
    hostedElicitationVersion?: number;
  },
) {
  const localPlaygroundMrtr =
    options.inProcessTools &&
    options.localIngress &&
    options.interactive &&
    !options.pluginWorkspace &&
    rawBody.localPlaygroundMrtrVersion === LOCAL_PLAYGROUND_MRTR_VERSION;
  const mrtrHandshake = rawBody.hostedMrtrVersion === HOSTED_MRTR_VERSION;
  // The hosted bridge suspends the loop; local forms resume inside the SDK tool call.
  const emulated = options.inProcessTools && options.usesMcpjamModel;
  const mrtrEnabled =
    !localPlaygroundMrtr &&
    emulated &&
    mrtrHandshake &&
    (options.standardForms ||
      pluginModelMrtrEnabled({
        emulated,
        workspace: options.pluginWorkspace && options.interactive,
        forms: options.pluginForms,
        serviceCredential: hasServiceCredential(),
        elicitationHandshake:
          options.hostedElicitationVersion === HOSTED_ELICITATION_VERSION,
        mrtrHandshake,
      }));
  const mrtrResumeRequest = parseMrtrChatResumeRequest(rawBody.mrtrResume);
  if (rawBody.mrtrResume !== undefined && !mrtrResumeRequest) {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Malformed mrtrResume descriptor",
    );
  }
  if (mrtrResumeRequest && !mrtrEnabled) {
    throw new WebRouteError(
      409,
      ErrorCode.VALIDATION_ERROR,
      "This turn cannot resume an MRTR continuation (version or engine mismatch)",
    );
  }
  return { localPlaygroundMrtr, mrtrEnabled, mrtrResumeRequest };
}

export function resolveTurnElicitationBridges(
  resources: TurnResources,
  options: {
    hosted: boolean;
    enabled: boolean;
    hostedOptions: ConstructorParameters<typeof HostedElicitationBridge>[0];
    clientCapabilities?: Record<string, unknown>;
    abortSignal?: AbortSignal;
    rawBody: Record<string, unknown>;
    hostedChatSessionId: unknown;
  },
) {
  const hosted =
    options.hosted && options.enabled
      ? new HostedElicitationBridge(options.hostedOptions)
      : undefined;
  resources.own(async () => {
    await hosted?.dispose();
  });
  const local = resolveAndOwnManagedElicitation(resources, {
    hosted: options.hosted,
    clientCapabilities: options.clientCapabilities,
    hostedCallback: hosted?.callback,
    abortSignal: options.abortSignal,
    rawBody: options.rawBody,
    hostedChatSessionId: options.hostedChatSessionId,
  });
  return { hosted, local };
}

export function resolveAndOwnManagedElicitation(
  resources: TurnResources,
  options: ManagedElicitationOptions,
) {
  const { rawBody, hostedChatSessionId, ...managedOptions } = options;
  let writer: { write: (chunk: UIMessageChunk) => void } | undefined;
  const managedElicitation = resolveManagedElicitation({
    ...managedOptions,
    owner: resolveManagedElicitationOwner(rawBody, hostedChatSessionId),
    emitEvent: (event: LocalPlaygroundElicitationEvent) => {
      if (!writer) {
        if (event.kind === "request") {
          throw new Error("The local elicitation stream is not ready");
        }
        logger.warn("Local elicitation terminal event had no stream writer", {
          kind: event.kind,
        });
        return;
      }
      try {
        const chunk = {
          type: LOCAL_PLAYGROUND_ELICITATION_DATA_PART_TYPE,
          data: event,
          transient: true,
        } satisfies UIMessageChunk;
        writer.write(chunk);
      } catch (error) {
        if (event.kind === "request") throw error;
        logger.warn("Could not write local elicitation terminal event", {
          kind: event.kind,
          error,
        });
      }
    },
  });
  if (managedElicitation.dispose) resources.own(managedElicitation.dispose);
  const requestMrtrForm = managedElicitation.requestMrtrForm;
  return {
    ...managedElicitation,
    ...(requestMrtrForm
      ? {
          collectorForServer: (serverId: string) =>
            collectManagedMrtrForms(serverId, requestMrtrForm),
        }
      : {}),
    attachStreamWriter: (streamWriter: { write: (chunk: UIMessageChunk) => void }) => {
      writer = streamWriter;
    },
  };
}
