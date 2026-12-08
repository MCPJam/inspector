/**
 * The one place a tool's approval requirement is computed.
 *
 * Every tool a turn advertises carries a `needsApproval` declaration, and this
 * module is where the value comes from. There is exactly one input besides the
 * tool's own nature: the host's `requireToolApproval` switch. Whether that
 * switch applies to a turn, and who answers, is {@link turnApprovalPolicy}'s.
 *
 * Local harness Off is pre-approval after explicit consent: MCPJam answers
 * native runtime approval requests while the runtime keeps its ask mode.
 * Host-executed tools retain their own floors, including `always`. A toggle
 * change never decides an approval that was already waiting.
 *
 * THE SWITCH DECIDES, for every tool the model calls to ACT. One setting, one
 * answer, and a user who turns it off sees no approval pill — on an MCP
 * server's tool, on a page's `webmcp_*` tool, on a browser verb, on a shell.
 *
 * It used to raise only. Several families sat at `always` and ignored it, so
 * "Tool Approval: off" still paused on the most common thing anyone does with
 * this product — open a page and click something. A switch that does not
 * govern the tools a person actually watches is not a switch, and the rule
 * "off means off" is worth more than a per-family judgement they cannot see.
 *
 * What is left at `never` is not a carve-out from that rule so much as the
 * absence of anything to decide: looking at something, listing your own
 * projects, the discovery meta-tools, loading a skill or reading its files.
 * Pausing an observation buys no safety and costs a click, and it is what the
 * setting's own copy promises.
 *
 * `always` is for what must ask whatever the switch says, because the switch
 * is a preference the REQUEST carries and these are not preferences. One
 * family sits there as a floor: the workspace operations that change state
 * (`built-in-tools/mcpjam.ts`, MJ-008). The workspace family's other gated
 * members, the reads that open a connection to a saved server, are handed a
 * setting the server resolves from saved configuration; the request's switch
 * can raise it but not lower it. The other thing that asks unconditionally is
 * a gate rather than a floor: while an MCP server's skill is in the
 * conversation, the shell and the saved-server resource read ask
 * (`server-skill-acting-gate.ts`). SEP-2640 puts the approval on acting on a
 * server's skill, not on reading it, so loading the skill sits at `never`.
 *
 * WHY A FLOOR RATHER THAN A BOOLEAN AT EACH BUILDER. Before this, each builder
 * wrote its own expression — `isLocal ? true : opts.requireToolApproval ===
 * true`, `APPROVAL_REQUIRED_IDS.has(id) && flag`, `delivery.kind ===
 * "attested" || engine === "local"` — and each was individually right and
 * collectively unreadable. Naming the three answers makes the policy for a
 * whole turn something you can read off the builders, and makes a future
 * setting a change to THIS function's inputs rather than to any engine.
 */

/**
 * What a tool family needs from the user, before the switch is consulted.
 *
 *  - `never`   — asking buys nothing. Reads, observations, discovery.
 *  - `setting` — every tool that acts: the user's switch decides.
 *  - `always`  — asks whatever the switch says. See the header: only the
 *                workspace operations that change state sit here, and a
 *                family that wants it should have to argue why the user's own
 *                switch does not apply.
 */
export type ApprovalFloor = "never" | "setting" | "always";

/**
 * The declaration for one tool.
 *
 * `requireToolApproval` is typed as `boolean` and callers must coerce: several
 * call sites thread an optional flag, and `undefined` reaching a `&&` is how a
 * real tool once came to declare `undefined` instead of `false`.
 */
export function needsApprovalFor(
  floor: ApprovalFloor,
  requireToolApproval: boolean,
): boolean {
  switch (floor) {
    case "never":
      return false;
    case "always":
      return true;
    case "setting":
      return requireToolApproval === true;
  }
}

/**
 * Where a turn comes from decides, before any tool is built, whether the
 * host's switch applies and who answers a call that needs approval. MCPJam's
 * engine and every harness read this one table, so a policy change edits it
 * and nothing else.
 *
 *  - `chat`      Playground and User Testing participants: the switch
 *                applies, and the person answers.
 *  - `eval`      Suite and quick runs: the switch does not apply, so only
 *                `always` tools need approval, and MCPJam denies them.
 *  - `synthetic` Swarms and simulated User Testing sessions: the switch
 *                applies, and MCPJam denies each gated call.
 *  - `api`       The v1 chat API: the switch does not apply; `toolMode`
 *                narrows the tools instead.
 *  - `event`     MCP Events: the switch does not apply; the trigger's
 *                `approvalPolicy` decides what runs.
 *
 * `toolMode` and `approvalPolicy` decide which tools may run at all; this
 * table decides only who answers.
 */
export type ApprovalOrigin = "chat" | "eval" | "synthetic" | "api" | "event";

export type TurnApprovalPolicy = {
  /** The host's `requireToolApproval` switch applies to this turn's tools. */
  readonly applySwitch: boolean;
  /** `deny`: nobody can answer, so MCPJam refuses the call with
   *  {@link SYNTHETIC_SESSION_APPROVAL_DENIAL} and the model carries on. */
  readonly answer: "person" | "deny";
};

const TURN_APPROVAL_POLICY: Readonly<
  Record<ApprovalOrigin, TurnApprovalPolicy>
> = {
  chat: { applySwitch: true, answer: "person" },
  eval: { applySwitch: false, answer: "deny" },
  synthetic: { applySwitch: true, answer: "deny" },
  api: { applySwitch: false, answer: "deny" },
  event: { applySwitch: false, answer: "deny" },
};

export function turnApprovalPolicy(origin: ApprovalOrigin): TurnApprovalPolicy {
  return TURN_APPROVAL_POLICY[origin];
}

/** The host's switch as a turn from `origin` applies it. */
export function appliedToolApproval(
  origin: ApprovalOrigin,
  requireToolApproval: unknown,
): boolean {
  return turnApprovalPolicy(origin).applySwitch && requireToolApproval === true;
}

/** MCPJam's engine pauses for the person (`prompt`) or answers each gated
 *  call itself with a denial and continues (`auto-deny`). */
export function engineApprovalMode(
  origin: ApprovalOrigin,
): "prompt" | "auto-deny" {
  return turnApprovalPolicy(origin).answer === "person" ? "prompt" : "auto-deny";
}

/** The answer a turn's `approvalMode` carries, for an engine that is handed
 *  the setting rather than the origin, such as a harness. */
export function approvalAnswerOf(
  approvalMode: string | undefined,
): TurnApprovalPolicy["answer"] {
  return approvalMode === "auto-deny" ? "deny" : "person";
}

/** What the model and the transcript read when MCPJam denies a call nobody
 *  can answer, on every engine, so a run reads the same whichever one ran it. */
export const SYNTHETIC_SESSION_APPROVAL_DENIAL =
  "This tool call needs human approval, but no one was present to approve it, " +
  "so MCPJam blocked it and nothing ran. To run it, use the Playground where " +
  "you can approve it, or turn off Require tool approval for this client.";

/** What the model reads when a case's saved decision denied the call. */
export const RECORDED_APPROVAL_DENIAL =
  "This tool call was denied, so nothing ran.";

/** What the model reads when the simulated user, asked to approve, said no. */
export const PERSONA_APPROVAL_DENIAL =
  "The simulated user denied this tool call, so nothing ran.";

/**
 * The key a tool result carries when a case's saved client decisions, not its
 * server, kept the call from running. Neither kind reached the server, so
 * neither is the server's error.
 *
 *  - `denied`  The case denied it, as the recording did. It is not a tool span
 *              or a tool error: the model reads the AI SDK's `execution-denied`
 *              output, as for a call the person denied in the Playground.
 *  - `refused` Nothing let it run: no rule fits, the rule's limit is used
 *              up, the approval couldn't be shown, or no one was present to
 *              approve it. The call still fails, since the run did not do what
 *              was asked.
 */
export const CLIENT_DENIAL_MARKER = "mcpjamClientDenial";

export type ClientDenial = "denied" | "refused";

/** Which kind of saved decision kept this result's call from running, if one did. */
export function clientDenialOf(result: unknown): ClientDenial | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  const value = (result as Record<string, unknown>)[CLIENT_DENIAL_MARKER];
  return value === "denied" || value === "refused" ? value : undefined;
}

/** The result of a call MCPJam refused because no one could approve it. */
export function refusedCallResult(text = SYNTHETIC_SESSION_APPROVAL_DENIAL) {
  return {
    isError: true,
    content: [{ type: "text" as const, text }],
    [CLIENT_DENIAL_MARKER]: "refused" as const,
  };
}

export function caseApprovalBlockedResult(answer: ClientDenial, native = false) {
  const result = answer === "refused"
    ? refusedCallResult()
    : {
        content: [{ type: "text" as const, text: RECORDED_APPROVAL_DENIAL }],
        [CLIENT_DENIAL_MARKER]: "denied" as const,
      };
  if (!native) return result;
  // Native clients validate structuredContent against the tool's success schema
  // and may drop custom result fields, so carry the denial in the error text.
  return {
    ...result,
    isError: true,
    content: [{ type: "text" as const, text: nativeCaseDenialText(answer) }],
  };
}

function nativeCaseDenialText(answer: ClientDenial): string {
  const reason = answer === "denied" ? RECORDED_APPROVAL_DENIAL : SYNTHETIC_SESSION_APPROVAL_DENIAL;
  return `${reason}\n[${CLIENT_DENIAL_MARKER}:${answer}]`;
}

/** The result of a call the simulated user was asked about and denied. It
 *  carries no marker: someone answered, so the run reads it as a denial. */
export function personaDeniedCallResult() {
  return {
    isError: true,
    content: [{ type: "text" as const, text: PERSONA_APPROVAL_DENIAL }],
  };
}

/** A refused call's result, also when the runtime hands it back as its JSON
 *  text, as Claude Code does. */
export function refusedCallResultOf(
  output: unknown,
): Record<string, unknown> | undefined {
  const result = clientDenialResultOf(output);
  return clientDenialOf(result) === "refused" ? result : undefined;
}

export function clientDenialResultOf(
  output: unknown,
): Record<string, unknown> | undefined {
  const text = textOutputValue(output) ?? output;
  const result =
    typeof text === "string" && text.includes(CLIENT_DENIAL_MARKER)
      ? parsedJson(text)
      : text;
  const content = Array.isArray(result) ? result
    : result && typeof result === "object" && "content" in result ? result.content
    : undefined;
  const block: unknown = Array.isArray(content) && content.length === 1 ? content[0] : undefined;
  const blockText = block && typeof block === "object" && "type" in block &&
    block.type === "text" && "text" in block ? block.text : undefined;
  for (const answer of ["denied", "refused"] as const) {
    const marker = nativeCaseDenialText(answer);
    if ([text, blockText].some((value) => typeof value === "string" && value.trimEnd().endsWith(marker))) {
      return { ...caseApprovalBlockedResult(answer), isError: true };
    }
  }
  if (result === null || typeof result !== "object") return undefined;
  if (CLIENT_DENIAL_MARKER in result && clientDenialOf(result)) return result;
  // Results from older Copilot turns may carry the marker in structuredContent.
  const structuredDenial = "structuredContent" in result
    ? clientDenialOf(result.structuredContent)
    : undefined;
  return structuredDenial ? { ...result, [CLIENT_DENIAL_MARKER]: structuredDenial } : undefined;
}

/** The text of an AI SDK `{ type: "text" | "error-text", value }` output. */
function textOutputValue(output: unknown): string | undefined {
  if (typeof output !== "object" || output === null) return undefined;
  const { type, value } = output as { type?: unknown; value?: unknown };
  return (type === "text" || type === "error-text") && typeof value === "string"
    ? value
    : undefined;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Text that only mentions the marker is not a refused call's result.
    return undefined;
  }
}

/** What a refused call's result says, for a transcript that shows its text. */
export function refusedCallText(result: unknown): string | undefined {
  if (clientDenialOf(result) !== "refused") return undefined;
  const { content } = result as { content?: unknown };
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  const text = (first as { text?: unknown } | undefined)?.text;
  return typeof text === "string" ? text : undefined;
}
