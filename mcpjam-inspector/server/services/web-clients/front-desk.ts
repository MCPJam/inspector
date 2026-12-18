import type { ToolPolicySnapshot } from "@mcpjam/sdk/contract";
import type {
  JournaledChat,
  SendJournal,
} from "../../utils/harness/real-ui/drive-turn.js";
import { RealUiError } from "../../utils/harness/real-ui/page-module.js";
import type { HoldGate } from "./hold-gate.js";
import type { WebTurnApproval } from "./run-web-client-turn.js";

export const frontDeskNames = {
  runner: ['idle', 'leased', 'resetting', 'quarantined'],
  status: ['active', 'held', 'resetting', 'closed'],
  end: ['released', 'expired'],
  send: ['sending', 'sent', 'not_sent'],
  settledBy: ['ack', 'reconciler', 'operator', 'project_admin'],
  affinity: ['required', 'preferred'],
  reset: ['fresh_chat', 'sign_out'],
  outcome: ['granted', 'wait', 'unsupported', 'ended'],
  wait: [
    'connector_busy',
    'account_busy',
    'account_not_signed_in',
    'runner_busy',
    'runner_unavailable',
  ],
  unsupported: [
    'deadline_passed',
    'no_runner_for_target',
    'requirement_unavailable',
  ],
  scope: ['input', 'capture'],
  ledger: ['forwarded', 'result', 'error', 'lost', 'refused'],
  refusal: ['no_hold', 'policy_denied', 'approval_required', 'not_recorded'],
} as const;

type Names<K extends keyof typeof frontDeskNames> =
  (typeof frontDeskNames)[K][number];
/** Why the gate refused a call, as its ledger row records it. */
export type Refusal = Names<"refusal">;
type ServerRequest = {
  serverId: string;
  approval: WebTurnApproval & { policy?: ToolPolicySnapshot };
};
export type GrantHold = ServerRequest & { connectorId: string };
export type LeaseRequest = {
  version: 1;
  organizationId: string;
  projectId: string;
  actorUserId: string;
  runId: string;
  ownerId?: string;
  turnId: string;
  attemptId: string;
  target: string;
  webAccountId: string;
  accountAffinity: Names<"affinity">;
  isolation: Names<"reset">;
  deadlineAt: number;
  servers: ServerRequest[];
};
export type Lease = {
  leaseId: string;
  generation: number;
  webAccountId: string;
  expiresAt: number;
  holds: GrantHold[];
  runnerId?: string;
  poolRevision?: string;
};
export type LeaseAnswer =
  | { outcome: "granted"; lease: Lease }
  | {
      outcome: "wait";
      reason: Names<"wait">;
      holding?: { status: Names<"status">; since: number; runId?: string };
    }
  | { outcome: "unsupported"; reason: Names<"unsupported"> }
  | { outcome: "ended"; leaseId: string; status: Names<"status"> };

export type SendKey = { leaseId: string; sendKey: string };
export type SendRow = SendKey &
  JournaledChat & {
    state: Names<"send">;
    at: number;
    conversationUrl?: string;
    settledBy?: Names<"settledBy">;
    settledAt?: number;
    evidenceRef?: string;
  };

/** What a turn that stopped after its claim and before its click shows. */
export const STOPPED_BEFORE_CLICK = "stopped_before_click";

/**
 * How a turn settles its send. `ack` is the driver's own confirmation and
 * always says `sent`; a send found not to have happened is the reconciler's
 * finding, with the evidence it rests on.
 */
export type SendSettlement =
  | (JournaledChat & {
      state: "sent";
      settledBy: "ack";
      conversationUrl?: string;
    })
  | { state: "not_sent"; settledBy: "reconciler"; evidenceRef: string };

export interface JournalService {
  read(key: SendKey): Promise<SendRow | undefined>;
  claim(row: SendRow & { state: "sending" }): Promise<boolean>;
  settle(key: SendKey, change: SendSettlement): Promise<void>;
}

export interface FrontDesk {
  identity: Pick<LeaseRequest, "organizationId" | "actorUserId" | "attemptId">;
  request(input: LeaseRequest): Promise<LeaseAnswer>;
  renew(leaseId: string): Promise<{ expiresAt: number }>;
  release(leaseId: string): Promise<"released" | "sending" | "forwarded">;
  journal: JournalService;
  calls: Pick<HoldGate, "forTurn">;
}

export function leaseJournal(
  service: JournalService,
  leaseId: string,
  assertActive: () => void,
): SendJournal {
  return {
    async read(sendKey) {
      const row = await service.read({ leaseId, sendKey });
      if (!row) return;
      if (
        row.leaseId !== leaseId ||
        row.sendKey !== sendKey ||
        row.state === "not_sent"
      )
        throw new RealUiError({
          kind: "driver",
          step: "send",
          message: "The send record does not belong to an open attempt.",
        });
      return {
        state: row.state,
        at: new Date(row.at).toISOString(),
        model: row.model,
        modelPinned: row.modelPinned,
        effort: row.effort,
        chatStart: row.chatStart,
        repliesBefore: row.repliesBefore,
        conversationUrl: row.conversationUrl,
      };
    },
    claim(sendKey, entry) {
      assertActive();
      return service.claim({
        ...entry,
        leaseId,
        sendKey,
        at: Date.parse(entry.at),
      });
    },
    async write(sendKey, entry) {
      if (entry.state !== "sent")
        throw new Error("Claim the send before recording it");
      const { at: _, ...chat } = entry;
      await service.settle({ leaseId, sendKey }, { ...chat, settledBy: "ack" });
    },
    notSent(sendKey) {
      return service.settle(
        { leaseId, sendKey },
        {
          state: "not_sent",
          settledBy: "reconciler",
          evidenceRef: STOPPED_BEFORE_CLICK,
        },
      );
    },
  };
}
