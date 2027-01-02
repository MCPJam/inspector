import { parseElicitationSchema } from "@/components/elicitation/schema";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ToolApprovalCard } from "@/components/chat-v2/thread/parts/tool-approval-card";
import { ElicitationRequestDialog } from "@/components/elicitation/ElicitationRequestDialog";
import type {
  RunClientControl,
  RunClientControlView,
  RunClientIntent,
} from "@/shared/run-client-control";

function withoutUnansweredDefaults(
  schema: unknown,
  answeredFields: string[],
): unknown {
  if (
    !schema ||
    typeof schema !== "object" ||
    !("properties" in schema) ||
    !schema.properties ||
    typeof schema.properties !== "object"
  ) {
    return schema;
  }
  const answered = new Set(answeredFields);
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties).map(([name, field]) => {
        if (
          answered.has(name) ||
          !field ||
          typeof field !== "object" ||
          !("default" in field)
        ) {
          return [name, field];
        }
        const { default: _default, ...rest } = field;
        return [name, rest];
      }),
    ),
  };
}

function mountRunClientControls(): RunClientControlView {
  const container = document.createElement("section");
  container.setAttribute("aria-label", "Pending client action");
  container.className = "fixed inset-x-4 bottom-4 z-10";
  document.body.append(container);
  const root = createRoot(container);
  let intent: RunClientIntent | null = null;
  let shown: RunClientControl | undefined;

  return {
    show(control, replay) {
      intent = null;
      shown = control;
      const emptySelections =
        control.kind === "question" && replay
          ? parseElicitationSchema(control.request.requestedSchema)
              .filter(
                (field) =>
                  field.kind === "multi-enum" &&
                  replay.emptySelections.includes(field.name),
              )
              .map((field) => [field.name, []] as const)
          : [];
      flushSync(() =>
        root.render(
          control.kind === "question" ? (
            <ElicitationRequestDialog
              key={control.request.rendezvousId}
              request={
                replay
                  ? {
                      ...control.request,
                      requestedSchema: withoutUnansweredDefaults(
                        control.request.requestedSchema,
                        replay.answeredFields,
                      ),
                    }
                  : control.request
              }
              onRespond={(answer) => {
                if (answer.action === "accept" && emptySelections.length > 0) {
                  // The form leaves a fully unchecked selection out of its payload.
                  answer = {
                    ...answer,
                    content: {
                      ...Object.fromEntries(emptySelections),
                      ...answer.content,
                    },
                  };
                }
                intent ??= { kind: "question", answer };
              }}
            />
          ) : (
            <ToolApprovalCard
              key={control.requestId}
              displayLabel={control.toolName}
              paramCount={Object.keys(control.input).length}
              hasInput
              inputData={control.input}
              visualState="pending"
              onDecision={(approved) => {
                intent ??= {
                  kind: "approval",
                  requestId: control.requestId,
                  approved,
                };
              }}
            />
          ),
        ),
      );
    },
    questionFields() {
      return shown?.kind === "question" ? parseElicitationSchema(shown.request.requestedSchema) : [];
    },
    takeIntent() {
      const result = intent;
      intent = null;
      return result;
    },
    clear() {
      intent = null;
      shown = undefined;
      flushSync(() => root.render(null));
    },
  };
}

const harnessWindow = globalThis as typeof globalThis & {
  __mcpjamClientControls?: RunClientControlView;
};
harnessWindow.__mcpjamClientControls = mountRunClientControls();
