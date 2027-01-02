import type {
  HostedElicitationAnswer,
  HostedElicitationRequestEvent,
} from "./hosted-elicitation";

export type RunClientControl =
  | { kind: "question"; request: HostedElicitationRequestEvent }
  | { kind: "approval"; requestId: string; toolName: string; input: Record<string, unknown> };

export type RunClientIntent =
  | { kind: "question"; answer: HostedElicitationAnswer }
  | { kind: "approval"; requestId: string; approved: boolean };

export interface RunClientControlView {
  show(control: RunClientControl, replay?: {
    answeredFields: string[];
    emptySelections: string[];
  }): void;
  questionFields(): Array<{
    name: string;
    kind: string;
    options?: Array<{ value: string }>;
  }>;
  takeIntent(): RunClientIntent | null;
  clear(): void;
}
