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

function mountRunClientControls(): RunClientControlView {
  const container = document.createElement("section");
  container.setAttribute("aria-label", "Pending client action");
  container.className = "fixed inset-x-4 bottom-4 z-10";
  document.body.append(container);
  const root = createRoot(container);
  let intent: RunClientIntent | null = null;
  let shown: RunClientControl | undefined;

  return {
    show(control) {
      intent = null;
      shown = control;
      flushSync(() =>
        root.render(
          control.kind === "question" ? (
            <ElicitationRequestDialog
              key={control.request.rendezvousId}
              request={control.request}
              onRespond={(answer) => {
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
