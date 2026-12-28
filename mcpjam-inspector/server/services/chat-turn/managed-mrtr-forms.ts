import {
  selectElicitationFormSchema,
  type ElicitationCallback,
  type MrtrInputCollector,
} from "@mcpjam/sdk";
import type { ElicitResult } from "@modelcontextprotocol/client";
import { LOCAL_MRTR_MAX_FRAME_BYTES } from "../../../shared/local-mrtr-wire.js";

/** Render only core forms; the SDK owns the continuation and its opaque state. */
export function collectManagedMrtrForms(
  serverId: string,
  requestForm: ElicitationCallback,
): MrtrInputCollector {
  return async ({ state, inputRequests, signal }) => {
    const forms = Object.entries(inputRequests).map(([key, request]) => {
      if (request.method !== "elicitation/create") {
        throw new Error("The local Playground only supports standard MCP forms");
      }
      const params = request.params;
      const selection = selectElicitationFormSchema(params, {
        extensionForms: false,
      });
      if (
        (params?.mode !== undefined && params.mode !== "form") ||
        typeof params?.message !== "string" ||
        selection.kind !== "schema"
      ) {
        throw new Error("The local Playground only supports standard MCP forms");
      }
      return [key, { message: params.message, schema: selection.schema }] as const;
    });
    if (Buffer.byteLength(JSON.stringify(forms)) > LOCAL_MRTR_MAX_FRAME_BYTES) {
      throw new Error("The form round exceeds the local size limit");
    }

    const responses: Array<[string, ElicitResult]> = [];
    for (const [key, form] of forms) {
      const response = await requestForm(
        {
          ...form,
          mode: "form",
          serverId,
          requestId: JSON.stringify([state.opId, state.round, key]),
        },
        signal,
      );
      responses.push([key, response]);
    }
    return Object.fromEntries(responses);
  };
}
