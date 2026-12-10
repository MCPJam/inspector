import {
  createRequestStateCodec,
  type CallToolResult,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { hashCanonicalJson } from "../../plugin-bundle/hashes.js";

const envelope = z.object({
  "io.modelcontextprotocol/protocolVersion": z.string().optional(),
  "io.modelcontextprotocol/clientCapabilities": z.unknown().optional(),
});
const capsSchema = z.object({
  elicitation: z.object({ form: z.object({}).optional() }),
  extensions: z.record(z.string(), z.unknown()).optional(),
});
const extForm = z.object({ form: z.object({}) });
const accepted = z.object({
  action: z.literal("accept"),
  content: z.object({ approve: z.literal(true) }),
});
const form = {
  type: "object" as const,
  required: ["approve"],
  properties: {
    approve: { type: "boolean" as const, title: "Approve this action" },
  },
};
const stopped = (message: string): CallToolResult => ({
  content: [{ type: "text", text: message }],
  structuredContent: { committed: false, message },
});

function profile(server: McpServer, ctx: ServerContext) {
  const meta = envelope.parse(ctx.mcpReq.envelope ?? {});
  const caps = capsSchema.safeParse(
    meta["io.modelcontextprotocol/clientCapabilities"] ?? server.server.getClientCapabilities()
  );
  return {
    version:
      meta["io.modelcontextprotocol/protocolVersion"] ??
      server.server.getNegotiatedProtocolVersion(),
    form: caps.success && caps.data.elicitation.form !== undefined,
    extended:
      caps.success && extForm.safeParse(caps.data.extensions?.["openai/elicitation"]).success,
  };
}

/** A conforming host keeps App-visible tools and widget-only results out of model context. */
export function reportConsent(key?: Uint8Array | string) {
  const codec = key ? createRequestStateCodec<string>({ key, ttlSeconds: 300 }) : undefined;
  return {
    verifyState: codec?.verify,
    async prepare(
      server: McpServer,
      ctx: ServerContext,
      actor: string,
      action: string,
      values: unknown
    ): Promise<CallToolResult> {
      const text = "Review the displayed scope before approving.";
      if (!codec)
        return stopped(
          "This installation cannot verify approvals. Reconnect after approval is configured."
        );
      if (profile(server, ctx).form)
        return {
          content: [{ type: "text", text }],
          structuredContent: { native: true },
        };
      const proof = await codec.mint(await hashCanonicalJson(["app", actor, action, values]));
      return {
        content: [{ type: "text", text }],
        structuredContent: { native: false },
        _meta: { "mcpjam/reportConfirmation": proof },
      };
    },
    async ask(
      server: McpServer,
      ctx: ServerContext,
      actor: string,
      action: string,
      values: unknown,
      message: string,
      receipt: string | undefined,
      commit: () => Promise<CallToolResult>
    ): Promise<CallToolResult | InputRequiredResult> {
      if (!codec)
        return stopped(
          "This installation cannot verify approvals. Reconnect after approval is configured."
        );
      if (receipt) {
        if (
          (await codec.verify(receipt, ctx)) !==
          (await hashCanonicalJson(["app", actor, action, values]))
        ) {
          throw new Error("This approval has expired or changed. Review the action again.");
        }
        return commit();
      }
      const binding = await hashCanonicalJson(["form", actor, action, values]);
      const state = ctx.mcpReq.requestState();
      if (ctx.mcpReq.inputResponses !== undefined || state !== undefined) {
        if (state !== binding)
          throw new Error("The approval no longer matches this action. Review it again.");
        return accepted.safeParse(ctx.mcpReq.inputResponses?.approval).success
          ? commit()
          : stopped("The action was not approved.");
      }
      const host = profile(server, ctx);
      if (!host.form)
        return stopped("Open the report and approve the displayed action in the App.");
      if (host.version && host.version >= "2026-07-28") {
        return {
          resultType: "input_required",
          requestState: await codec.mint(binding),
          inputRequests: {
            approval: {
              method: "elicitation/create",
              params: {
                mode: "form",
                message,
                requestedSchema: host.extended ? { type: "object", properties: {} } : form,
                ...(host.extended
                  ? {
                      _meta: {
                        "openai/elicitation": { requestedSchema: form },
                      },
                    }
                  : {}),
              },
            },
          },
        };
      }
      const answer = await ctx.mcpReq.elicitInput({
        mode: "form",
        message,
        requestedSchema: form,
      });
      return accepted.safeParse(answer).success
        ? commit()
        : stopped("The action was not approved.");
    },
  };
}
export type ReportConsent = ReturnType<typeof reportConsent>;
