import { ReadResourceResultSchema } from "@modelcontextprotocol/core";
import {
  callDirectoryJsonRpc,
  dialToolCall,
  DialectAwareJsonSchemaValidator,
  type DirectoryDialOptions,
  type DirectoryReviewerIdentityEvidence,
  type DirectoryTestCase,
  type DirectoryToolCallEvidence,
  type DirectoryToolEvidence,
  type EmulatorCheckState,
  type EmulatorWidgetReceipt,
} from "@mcpjam/sdk";
import { isAppOnlyTool } from "@mcpjam/sdk/host-config/internal";
import {
  bundledHostCompatCatalog,
  getCatalogHost,
} from "@mcpjam/sdk/host-compat";
import { resolveToolUiResourceUri } from "@mcpjam/sdk/widget-runtime";
import { McpAppBrowserHarness } from "../../utils/mcp-app-browser-harness.js";
import { renderMcpAppToolResult } from "../../utils/mcp-app-render-observation.js";

import type {
  SavedRehearsalMedia,
  ReviewerMediaReference,
} from "./rehearsal-media.js";

export interface PublishingRehearsal {
  evidenceSource?: "emulator-case";
  reviewerAccountId?: string;
  reviewerAttemptId?: string;
  media?: ReviewerMediaReference[];
  mediaGap?: string;
  engine: "mcpjam-emulator";
  caseId: string;
  toolName: string;
  scope: "anonymous" | "organization" | "account" | "unverified";
  status: "passed" | "failed" | "unverified";
  observation: string;
  /** Only the outcome of matching is stored. Tool text and identity values remain private. */
  redactedResult?: { expectedValueMatched: boolean | null; toolReturnedError: boolean | null };
}
export interface RehearsalMedia {
  screenshot: Uint8Array;
  recording?: Uint8Array;
}
export interface RehearsalCollection {
  widgets: EmulatorWidgetReceipt[];
  marketplace?: "openai" | "claude";
  reviewerAttemptId?: string;
  selected?: PublishingRehearsal;
  saveMedia?: (
    caseId: string,
    media: RehearsalMedia,
  ) => Promise<SavedRehearsalMedia>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateRehearsalOutput(
  schema: unknown,
  result?: Record<string, unknown>,
): EmulatorCheckState {
  if (schema === undefined) return "not-applicable";
  if (!isObject(schema) || !result) return "unverified";
  let unsupported = false;
  const validator = new DialectAwareJsonSchemaValidator({
    onUnknownDialect: () => {
      unsupported = true;
    },
  });
  try {
    const check = validator.getValidator(schema);
    if (unsupported) return "unverified";
    return isObject(result.structuredContent) &&
      check(result.structuredContent).valid
      ? "passed"
      : "failed";
  } catch (error) {
    // Invalid schema syntax and unresolved references prevent validation. Never
    // include a validator's echo of the schema or result in a shared report.
    if (!(error instanceof Error)) throw error;
    return "unverified";
  }
}

export function visibleReviewerText(
  result: Record<string, unknown>,
  marketplace: "openai" | "claude" = "openai",
) {
  const host = getCatalogHost(
    bundledHostCompatCatalog(),
    marketplace === "claude" ? "claude-desktop" : "chatgpt",
  );
  const rule = host?.modelVisibleMcpToolResults?.structuredContent;
  const structured = isObject(result.structuredContent);

  const blocks = Array.isArray(result.content)
    ? result.content.filter(isObject)
    : [];
  const showBlocks = rule !== "preferred" || !structured;
  const showStructured = rule !== "fallback" || !blocks.length;
  const texts = (showBlocks ? blocks : [])
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text);
  // Only values are comparable. A property called "reviewer" cannot prove
  // that the tool returned a reviewer named "reviewer".
  if (showStructured && structured) {
    const visit = (value: unknown) => {
      if (Array.isArray(value) || isObject(value))
        Object.values(value).forEach(visit);
      else if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      )
        texts.push(String(value));
    };
    visit(result.structuredContent);
  }
  return texts.join("\n").trim();
}

export function reviewerScope(
  anonymous: boolean,
  identity?: DirectoryReviewerIdentityEvidence,
): PublishingRehearsal["scope"] {
  if (anonymous) return "anonymous";
  if (identity?.outcome !== "verified") return "unverified";
  if (
    identity.expected?.identity &&
    identity.observed?.identity === identity.expected.identity
  )
    return "account";
  if (
    identity.expected?.organization &&
    identity.observed?.organization === identity.expected.organization
  )
    return "organization";
  return "unverified";
}

export async function runEmulatorReviewerCase(options: {
  tool: DirectoryToolEvidence;
  testCase: DirectoryTestCase;
  args: Record<string, unknown>;
  capture: string[];
  sessionId?: string;
  id: number;
  dial: DirectoryDialOptions;
  signal: AbortSignal;
  reviewerAccountId?: string;
  scope: PublishingRehearsal["scope"];
  collection: RehearsalCollection;
  selected: boolean;
  observeToolResult?: (result: Record<string, unknown>) => void;
}): Promise<DirectoryToolCallEvidence> {
  const { tool, testCase, collection, signal, dial, sessionId } = options;
  const meta = tool._meta ?? {};
  if (isAppOnlyTool(meta)) {
    const observation =
      "The selected tool is only visible to the component. Select a model-callable read-only tool for this rehearsal.";
    if (options.selected)
      collection.selected = {
        engine: "mcpjam-emulator",
        caseId: testCase.id,
        toolName: tool.name,
        scope: options.scope,
        status: "unverified",
        observation,
      };
    return { error: observation };
  }
  const legacyUri = meta["openai/outputTemplate"];
  const uri =
    resolveToolUiResourceUri(meta) ??
    (typeof legacyUri === "string" && legacyUri.startsWith("ui://")
      ? legacyUri
      : undefined);
  let raw: Record<string, unknown> | undefined;
  let call: DirectoryToolCallEvidence | undefined;
  let hidden: EmulatorCheckState = "unverified";
  let schema: EmulatorCheckState = "unverified";
  let network: EmulatorWidgetReceipt["network"];
  let renderStatus: string | undefined;
  let template: EmulatorWidgetReceipt["template"];
  let screenshot: Uint8Array | undefined;
  let captures: SavedRehearsalMedia | undefined;
  const prohibited = () =>
    Promise.reject(
      new Error("This reviewer case authorized one read-only tool call."),
    );
  const harness = new McpAppBrowserHarness({
    callTool: prohibited,
    readResource: prohibited,
    blockPrivateNetworks: true,
    observeWidgetNetwork: !!uri,
  });
  const abort = () => {
    void harness.dispose();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const result = await harness.rehearseReadOnlyCase(
      tool.name,
      testCase.expectedVisibleValue,
      async () => {
        signal.throwIfAborted();
        call = await dialToolCall(
          dial,
          tool.name,
          sessionId,
          options.id,
          options.args,
          options.capture,
          (result) => {
            if (result.isError !== true) raw = result;
            options.observeToolResult?.(result);
          },
        );
        return {
          text: raw ? visibleReviewerText(raw, collection.marketplace) : "",
          successful: !!raw && raw.isError !== true,
        };
      },
      signal,
    );
    hidden = result.state;
    screenshot = Buffer.from(result.screenshot, "base64");
    schema = validateRehearsalOutput(tool.outputSchema, raw);
    if (uri && raw) {
      const render = await renderMcpAppToolResult({
        harness,
        toolName: tool.name,
        toolCallId: testCase.id,
        serverId: "reviewer",
        toolMetadata: { ...meta, "ui/resourceUri": uri },
        toolInput: options.args,
        output: raw,
        injectOpenAiCompat:
          collection.marketplace !== "claude" && typeof legacyUri === "string",
        mcpClientManager: {
          readResource: async (_server, params) => {
            if (params.uri !== uri)
              throw new Error(
                "The case only reads the tool's declared template.",
              );
            const reply = await callDirectoryJsonRpc(
              dial,
              options.id + 20000,
              "resources/read",
              { uri },
              sessionId ? { "mcp-session-id": sessionId } : undefined,
            );
            const response = ReadResourceResultSchema.parse(
              reply.document?.result,
            );
            const contents = response.contents.filter(
              (resource) => resource.uri === uri,
            );
            const resource = contents[0];
            if (resource) {
              const info = resource._meta;
              const domain = isObject(info?.ui)
                ? info.ui.domain
                : info?.["openai/widgetDomain"];
              template = {
                mimeType: resource.mimeType,
                ...(typeof domain === "string" && { domain }),
              };
            }
            return { ...response, contents };
          },
        },
      });
      renderStatus = render.status;
      network = render.networkObservation;
      if (render.status === "rendered" && render.screenshotBase64)
        screenshot = Buffer.from(render.screenshotBase64, "base64");
    }
    if (screenshot && options.selected && collection.saveMedia) {
      const recording = await harness.collectVideo();
      captures = await collection.saveMedia(testCase.id, {
        screenshot,
        ...(recording && { recording }),
      });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof Error)) throw error;
    // A renderer can be unavailable after a real successful tool call. Keep its
    // independent observations, and never repeat the operation to obtain media.
  } finally {
    signal.removeEventListener("abort", abort);
    await harness.dispose();
  }
  if (uri)
    collection.widgets.push({
      uri,
      tool: tool.name,
      caseId: testCase.id,
      engine: "mcpjam-emulator",
      withoutWidget: hidden,
      outputSchema: schema,
      network,
      renderStatus,
      template,
    });
  if (options.selected) {
    const status =
      !call || options.scope === "unverified"
        ? "unverified"
        : call.result?.isError || call.rpcError
          ? "failed"
          : hidden === "passed" || hidden === "failed"
            ? hidden
            : "unverified";
    const observation =
      status === "passed"
        ? "The reviewer case returned the expected visible value with the widget hidden."
        : status === "failed"
          ? "The tool returned an error or the expected value was missing from the visible result."
          : options.scope === "unverified"
            ? "The sign-in check could not establish the reviewer identity or organization."
            : !testCase.expectedVisibleValue
              ? "Enter a literal expected value and run the reviewer case again."
              : "The emulator could not verify the visible result. Check browser availability and the reviewer connection, then rerun.";
    collection.selected = {
      engine: "mcpjam-emulator",
      caseId: testCase.id,
      toolName: tool.name,
      scope: options.scope,
      status,
      observation,
      ...(call && {
        evidenceSource: "emulator-case",
        redactedResult: {
          expectedValueMatched: hidden === "unverified" ? null : hidden === "passed",
          toolReturnedError: call.rpcError ? true : (call.result?.isError ?? null),
        },
      }),
      ...(call &&
        options.reviewerAccountId && {
          reviewerAccountId: options.reviewerAccountId,
          ...(collection.reviewerAttemptId && {
            reviewerAttemptId: collection.reviewerAttemptId,
          }),
        }),
      ...(captures ?? {
        mediaGap: "The reviewer rehearsal did not save a capture.",
      }),
    };
  }
  return (
    call ?? {
      error:
        "The emulator could not complete the reviewer tool call. Check browser availability and rerun.",
    }
  );
}
