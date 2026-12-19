import {
  MAX_RESPONSE_CLOSE_TO_CHARS,
  normalizeCloseToText,
} from "./response-close-to.js";
import {
  MATCH_PATH_PATTERN,
  MATCH_PATTERN_FLAGS,
  MAX_MATCH_PATH_CHARS,
  MAX_MATCH_PATTERN_CHARS,
  MAX_MATCH_PATTERNS,
  MIN_MATCH_PATH_CHARS,
  matchBoundsError,
  matchPatternError,
  type MatchPatternFlags,
  type MatchUnit,
} from "./pattern-match.js";
/**
 * State-based predicate system for deterministic eval gating.
 *
 * A {@link Predicate} is a declarative assertion over a single iteration's
 * transcript. Predicates are the **gate**: a pure function of the transcript
 * yields the same verdict every time (same transcript → same result), which is
 * the property a CI release gate requires and a stochastic LLM judge cannot
 * provide. The `serverQuality` LLM judge remains the advisory **insight** layer.
 *
 * The union grows only when a real corpus task demands a new kind — not
 * speculatively. Kinds split three ways by METHOD, and the method decides
 * what a kind may claim: measurement against an author-set threshold,
 * deterministic validation, or a heuristic. Heuristics are named in
 * {@link OBSERVATION_PREDICATE_KINDS} and may never gate.
 *
 * Hosted in `@mcpjam/sdk` (browser-safe; reuses the `../matchers` argument
 * engine) so the inspector GUI runner and the `mcpjam cloud eval` CLI share one
 * implementation.
 */

import { z } from "zod";
import type { EvalMatchOptions } from "../matchers.js";
import {
  serverAskedAnswerSchema,
  type ServerAskedAnswer,
} from "./client-decisions.js";
import type { CheckPolicy } from "./policy.js";

/**
 * Argument-matching mode reused from the eval matcher
 * (`EvalMatchOptions.argumentMatching`):
 *
 *   - `"partial"` (default) — only the keys present in `args` are checked;
 *     the actual call may carry extra keys; placeholder strings like
 *     `"string"`/`"number"`/`"any"` are interpreted as type checks.
 *   - `"exact"`   — deep equality on the args object; no extras, no placeholders.
 *   - `"ignore"`  — arguments are not compared (only the tool name matters).
 */
export type ArgMatchMode = NonNullable<EvalMatchOptions["argumentMatching"]>;

/**
 * Expected-argument matcher for {@link Predicate} `toolCalledWith`.
 *
 * `args` is the expected argument shape; `argumentMatching` selects the
 * semantics. Reuses the exact same engine as the tool-call matcher so a
 * predicate and the existing `expectedToolCalls` matcher agree on what
 * "these args match" means.
 */
export type ArgMatcher = {
  args: Record<string, unknown>;
  /** Defaults to `"partial"` when omitted. */
  argumentMatching?: ArgMatchMode;
};

/** The author-provided JSON Schema document for a result check. */
export type AuthoredResultSchema = Record<string, unknown> | boolean;

/**
 * The deterministic predicate library.
 *
 * Discriminated on `type`. Each variant is evaluated by a pure function over
 * the {@link IterationTranscript}. Intersected with {@link CheckPolicy} so
 * any kind can be marked advisory (`role: "advisory"`, `severity: "warn"`)
 * without a parallel field.
 */
export type Predicate = (
  | { type: "toolDescriptionsPresent"; minLength?: number }
  | {
      type: "toolAnnotationsPresent";
      require?: ("readOnlyHint" | "destructiveHint")[];
    }
  | { type: "toolNamesUnique" }
  | { type: "noDeprecatedToolExposed" }
  | { type: "toolInputSchemasWellFormed" }
  | { type: "toolOutputSchemasPresent" }
  /** A call to `toolName` whose args satisfy `args` occurred at least `minCount` (default 1) times. */
  | {
      type: "toolCalledWith";
      toolName: string;
      args: ArgMatcher;
      minCount?: number;
    }
  /** `toolName` was called at least once (args irrelevant). */
  | { type: "toolCalledAtLeastOnce"; toolName: string }
  /** `toolName` was never called (forbidden tool). */
  | { type: "toolNeverCalled"; toolName: string }
  /**
   * No tool OUTSIDE `toolNames` was called.
   *
   * Subset semantics: it says nothing about whether the listed tools WERE
   * called (`toolCalledAtLeastOnce` says that), only that nothing else was.
   * An EMPTY list means no tool at all was called — the negative case, as a
   * check that can be turn-scoped and can carry a role.
   */
  | { type: "onlyToolsCalled"; toolNames: string[] }
  /** The first tool call observed in the transcript was `toolName`. */
  | { type: "firstToolWas"; toolName: string }
  /** The final assistant message contains `needle`. Case-insensitive unless `caseSensitive`. */
  | {
      type: "responseCloseTo";
      reference: string;
      maxDistance: number;
      caseSensitive?: boolean;
      normalizeWhitespace?: boolean;
    }
  | { type: "responseContains"; needle: string; caseSensitive?: boolean }
  /** The final assistant message matches the regular expression `pattern` (regex source, no flags). */
  | { type: "responseMatches"; pattern: string }
  /** No tool produced an error (neither MCP `isError: true` nor a JSON-RPC/transport failure). */
  | { type: "noToolErrors" }
  /** The final assistant message is a non-empty (non-whitespace) string. */
  | { type: "finalAssistantMessageNonEmpty" }
  /** Total token usage for the iteration is strictly under `tokens`. */
  | { type: "tokenBudgetUnder"; tokens: number }
  /**
   * At least one widget render observation (narrowed to `toolName` when set)
   * has `status === "rendered"`. Fails closed when the iteration recorded no
   * render observations in scope.
   */
  | { type: "widgetRendered"; toolName?: string }
  /**
   * A server asked the person a question whose message contains
   * `messageContains`, at least `minCount` times (default 1), from `server`
   * when set, counting only questions answered as `answer` says when set.
   * Reads `clientDecisions`; fails closed when the iteration recorded none.
   */
  | {
      type: "serverAsked";
      server?: string;
      messageContains: string;
      minCount?: number;
      answer?: ServerAskedAnswer;
    }
  /**
   * A tool call on `toolName` (from `server` when set) was decided
   * `decision`, at least `minCount` times (default 1). Reads
   * `clientDecisions`; fails closed when the iteration recorded none.
   */
  | {
      type: "approvalDecided";
      server?: string;
      toolName: string;
      decision: "approved" | "denied";
      minCount?: number;
    }
  /**
   * Every rendered widget observation (narrowed to `toolName` when set) mounted
   * in strictly under `ms` milliseconds. Fails closed when no observation in
   * scope rendered — an unrendered widget has no latency to attest.
   */
  | { type: "widgetRenderLatencyUnder"; ms: number; toolName?: string }
  /**
   * No widget render observation (narrowed to `toolName` when set) captured
   * console errors. Fails closed when the iteration recorded no render
   * observations in scope.
   */
  | { type: "widgetNoConsoleErrors"; toolName?: string }
  /**
   * The iteration used STRICTLY FEWER than `turns` user turns.
   *
   * A "turn" is one user-role message in the transcript, so this expresses
   * "resolved in under N turns" without conflating it with a run's `maxTurns`
   * cap — that bounds the agent loop, this grades the outcome. Fails closed
   * when the transcript carries no turn count: an unmeasured budget is not a
   * met budget.
   */
  | { type: "turnCountUnder"; turns: number }
  /**
   * OBSERVATION. The final assistant message does not end with a question.
   *
   * What it sees is exactly what it says: the last non-empty line of the final
   * message, and whether it ends in `?`. It does NOT distinguish an answer that
   * stopped to ask for a missing parameter from a complete answer that ends by
   * offering more ("Would you like a breakdown?"), and the label must never
   * call it "clarifying". Report-only for that reason; the corpus holds both
   * shapes.
   */
  | { type: "noEndingQuestion" }
  /**
   * Every observed call in scope settled in strictly under `ms`.
   *
   * MEASUREMENT against an author-set threshold, so it may gate. Latency alone
   * is never a verdict: nothing derives one from a duration unless the author
   * wrote the ceiling down here.
   *
   * `status: "error"` — never a pass, never a fail — when the capture carries
   * no timing for the calls in scope. A harness that narrated its calls has no
   * measurement to attest, and an unmeasured budget is not a met budget.
   */
  | { type: "toolLatencyUnder"; ms: number; toolName?: string }
  /** A tool result in scope contains `needle`. Case-insensitive unless set. */
  | {
      type: "toolResultContains";
      needle: string;
      caseSensitive?: boolean;
      toolName?: string;
    }
  /**
   * Every tool result in scope validates against the authored JSON Schema.
   *
   * Any JSON root: protocol 2026-07-28 dropped 2025-11-25's object-only
   * restriction on `structuredContent`, so requiring an object here would fail
   * servers that are correct under the current spec.
   *
   * `schema: "declared"` validates each result's `structuredContent` against
   * the output schema its own tool declared instead of one authored schema.
   */
  | {
      type: "toolResultMatchesSchema";
      /** Unsupported legacy roots are readable so the check can be repaired. */
      schema: AuthoredResultSchema | "declared" | unknown[] | number | null;
      toolName?: string;
    }
  /**
   * Every tool result in scope is strictly under `maxBytes`.
   *
   * Graded on what the SERVER returned, measured before our own storage cap —
   * see {@link TranscriptToolResultSize}. Bytes, not tokens: tokens are an
   * estimate and a budget must be graded on a measurement.
   */
  | { type: "toolResultSizeUnder"; maxBytes: number; toolName?: string }
  /**
   * Every observed call's arguments validate against the tool's DECLARED
   * `inputSchema`.
   *
   * Deterministic validation of the server's own contract, so it may gate.
   * Violations are classified — a missing required property, a wrong type, a
   * value outside an enum, a key a closed schema forbids — because those are
   * four different notes to a server developer.
   *
   * WHAT IT DOES NOT DO: schema validity does not establish that the arguments
   * match the user's intent. A search for closed web tickets when the user
   * asked about open mobile bugs is schema-perfect. Semantic mismatch stays a
   * judged question.
   */
  | { type: "argumentsMatchToolSchema"; toolName?: string }
  /**
   * A call to `toolName` whose input matches EVERY pattern in `patterns`
   * occurred at least `min` (default 1) and at most `max` times.
   *
   * ONE CALL, ALL PATTERNS: three labels split across three calls never add
   * up to a match. "Any of these" is alternation inside one pattern (`A|B`).
   * The subject is the whole arguments object as canonical JSON (sorted keys,
   * no whitespace), or, with `path` (a one-key JSON Pointer, `"/elements"`),
   * only that argument — a string value as it is, anything else as canonical
   * JSON; a call without that key does not match. Patterns run on re2js
   * (linear time; no lookaround, no backreferences) with the one shared
   * `flags` set.
   *
   * `min` and `max` count MATCHING calls, not all calls. `min: 0, max: 0`
   * means "no call matches" — NOT "the tool was never called", which is
   * `toolNeverCalled`. A call whose subject cannot be read (over the budget,
   * or not serializable) is counted neither way, and a verdict it could have
   * decided is `status: "error"`.
   */
  | {
      type: "toolInputMatches";
      toolName: string;
      patterns: string[];
      flags?: MatchPatternFlags;
      path?: string;
      min?: number;
      max?: number;
    }
  /**
   * A tool result in scope — every result, or only `toolName`'s — whose
   * content matches EVERY pattern occurred at least `min` (default 1) and at
   * most `max` times. The output-side twin of `toolInputMatches`.
   *
   * ONE RESULT, ALL PATTERNS. The subject is what `toolResultContains`
   * searches — the text, then `structuredContent`, then the `json` part, JSON
   * as canonical JSON — or, with `path`, the value under that key in
   * `structuredContent` (in `json` when there is no `structuredContent`). A
   * result without the key does not match. `isError` results count like any
   * other: an error result is still what the tool returned.
   *
   * `min` and `max` count MATCHING results. A result whose text was truncated
   * for storage, or whose subject is over the budget, is counted neither way;
   * so are results the capture never recorded. A verdict either could have
   * decided is `status: "error"`.
   */
  | {
      type: "toolResultMatches";
      toolName?: string;
      patterns: string[];
      flags?: MatchPatternFlags;
      path?: string;
      min?: number;
      max?: number;
    }
  /**
   * OBSERVATION. No call repeated the one immediately before it with equal
   * arguments.
   *
   * A poll loop and a retry after a transient failure are both exactly this
   * shape, and both are correct. Report-only for that reason; the corpus holds
   * both counterexamples.
   */
  | { type: "noRepeatedIdenticalCall"; toolName?: string }
  /** Strictly fewer than `count` calls in scope. Measurement vs a ceiling. */
  | { type: "toolCallCountUnder"; count: number; toolName?: string }
  /**
   * Every call to `beforeToolName` was preceded by a call to `toolName`.
   *
   * Deterministic validation of an authored route. Vacuously true when
   * `beforeToolName` never ran — the rule has nothing to violate.
   */
  | { type: "toolCalledBefore"; toolName: string; beforeToolName: string }
  /**
   * OBSERVATION. No called tool's own description marks it deprecated.
   *
   * A regex over a description is a heuristic: "Replaces the deprecated
   * `old_search` tool" describes a CURRENT tool. Anchored to self-deprecation
   * to keep that case out, and Report/Warn only because the anchor is still a
   * guess about prose.
   */
  | { type: "noDeprecatedToolCalled" }
  /**
   * No called tool declares `annotations.destructiveHint: true`.
   *
   * Deterministic validation, not a guess: an annotation is the server's own
   * DECLARATION. The author asserts the prompt is read-only by adding this
   * check; the predicate only reads the hint. Passes when no tools were
   * called; when a tool was called, returns `status: "error"` if no tool in
   * the inventory carries annotations at all (or the called tool has none) —
   * a pass there would read as "nothing destructive was called".
   */
  | { type: "noDestructiveToolCalled" }
  /**
   * OBSERVATION. Every tool error message names one of that tool's input keys,
   * or a value the call actually sent.
   *
   * NOT a measure of recovery quality. "Rate limited. Retry in 30 seconds." is
   * exactly what a good error looks like and names nothing; naming an input
   * would add nothing to it. The label says what was seen — "a tool error did
   * not name an input" — and the quality question stays with the judge.
   */
  | { type: "toolErrorNamesInput"; toolName?: string }
  /**
   * OBSERVATION. A page whose length equals its requested limit carries
   * recognized continuation metadata.
   *
   * A FULL PAGE IS NOT PROOF MORE RESULTS EXIST — 25 of 25 may be all there
   * is. The label therefore reads "a full page carried no continuation
   * metadata" and never "truncated".
   */
  | { type: "fullPageHasContinuation"; toolName?: string }
  /**
   * The context an App's view added to a model request (from `toolName`'s
   * view when set) contains `needle`. Case-insensitive unless set. Reads
   * `viewContext`; fails closed when the iteration recorded none.
   */
  | {
      type: "viewContextSent";
      toolName?: string;
      needle: string;
      caseSensitive?: boolean;
    }
) &
  CheckPolicy;

/** The `type` discriminants of {@link Predicate}, for validators. */
export type PredicateType = Predicate["type"];

/**
 * Predicate kinds that may be authored on an individual prompt turn (evaluated
 * against that turn's slice of the transcript).
 *
 * A kind is turn-scopable when its EVIDENCE exists in a turn slice.
 * `buildTurnTranscript` carries the turn's tool calls, tool errors, assistant
 * message and render observations — and nothing else. So the case-only kinds
 * are:
 *
 *   - `tokenBudgetUnder` / `turnCountUnder` — per-turn token usage is not
 *     captured, and a turn's own turn count is always 1;
 *   - every kind that reads tool RESULTS, per-call TIMINGS or the tool
 *     INVENTORY — a turn slice carries none of the three, so a turn-scoped
 *     one would report `status: "error"` on every turn.
 *
 * Mirrored in `mcpjam-backend/convex/lib/predicates.ts`
 * (`TURN_SCOPABLE_PREDICATE_KINDS`). Used by the per-turn "Add check" menu and
 * the backend write-time guard.
 */
export const TURN_SCOPABLE_PREDICATE_KINDS = [
  "toolCalledWith",
  "toolCalledAtLeastOnce",
  "toolNeverCalled",
  "onlyToolsCalled",
  "firstToolWas",
  "responseCloseTo",
  "responseContains",
  "responseMatches",
  "noToolErrors",
  "finalAssistantMessageNonEmpty",
  "widgetRendered",
  "widgetRenderLatencyUnder",
  "widgetNoConsoleErrors",
  "noEndingQuestion",
  // Read only the turn's own calls, which `buildTurnTranscript` carries.
  "toolCallCountUnder",
  "toolCalledBefore",
  "noRepeatedIdenticalCall",
  "toolInputMatches",
] as const satisfies readonly PredicateType[];

export function isTurnScopablePredicateKind(kind: string): boolean {
  return (TURN_SCOPABLE_PREDICATE_KINDS as readonly string[]).includes(kind);
}

/**
 * Predicates that need `renderObservations` — the widget render status, latency
 * and console errors that ONLY the hosted headless-browser runner captures.
 *
 * They fail closed on an empty scope (a missing observation is not a pass), so
 * authoring one where nothing can produce observations means a guaranteed
 * failure with a confusing reason rather than a skip. Code-first callers get a
 * construction-time error instead; see `assertLocallyEvaluablePredicates`.
 */
export const RENDER_OBSERVATION_PREDICATE_KINDS = [
  "widgetRendered",
  "widgetRenderLatencyUnder",
  "widgetNoConsoleErrors",
] as const satisfies readonly PredicateType[];

/**
 * Predicates that read `clientDecisions`: the questions a server asked and the
 * tool calls a client decided during the iteration. Only a hosted eval run's
 * client records them, so they fail closed on a transcript without the
 * channel, and code-first and local runs refuse them up front.
 */
export const CLIENT_DECISION_PREDICATE_KINDS = [
  "serverAsked",
  "approvalDecided",
] as const satisfies readonly PredicateType[];

/**
 * Predicates that grade the model's reply (`finalAssistantMessage`). A run
 * with no model, such as a frozen run, has no reply for them to read.
 */
export const FINAL_MESSAGE_PREDICATE_KINDS = [
  "responseCloseTo",
  "responseContains",
  "responseMatches",
  "finalAssistantMessageNonEmpty",
  "noEndingQuestion",
] as const satisfies readonly PredicateType[];

export function requiresRenderObservations(kind: string): boolean {
  return (RENDER_OBSERVATION_PREDICATE_KINDS as readonly string[]).includes(
    kind
  );
}

/**
 * OBSERVATION kinds — heuristics, not objective quality tests.
 *
 * Each of these is a pattern that can be right about what it saw and still be
 * wrong about what it means. "Ends with a question" is true of "Would you like
 * a breakdown?"; an identical repeat is what a poll loop looks like; a full
 * page is not proof that more results exist. A deterministic implementation
 * does not make any of that an objective grade.
 *
 * So the policy is one rule carried through validation and presentation:
 * an observation kind is **advisory only**. It is refused as gating at
 * the write boundary (here, and in the backend's `assertValidPredicate`), it
 * is not offered a Gate segment in the UI, it is never promoted into
 * `expectedToolCalls`, and it never enters `allGatingScorersPassed`.
 *
 * Mirrored in `mcpjam-backend/convex/lib/predicates.ts`
 * (`OBSERVATION_PREDICATE_KINDS`) and proven by the shared parity fixtures.
 */
export const OBSERVATION_PREDICATE_KINDS = [
  "noDeprecatedToolExposed",
  "noEndingQuestion",
  "noRepeatedIdenticalCall",
  "noDeprecatedToolCalled",
  "toolErrorNamesInput",
  "fullPageHasContinuation",
] as const satisfies readonly PredicateType[];

export function isObservationPredicateKind(kind: string): boolean {
  return (OBSERVATION_PREDICATE_KINDS as readonly string[]).includes(kind);
}

/**
 * Author-content caps, enforced at the schema so an oversized predicate is
 * refused where it is written rather than truncated where it is read.
 *
 * `schema` and `needle` are AUTHOR content: they are capped, never redacted —
 * redaction would destroy the assertion's meaning. Live-run values
 * interpolated into reasons go through the evaluator's `brief()`/`redact()`.
 * Mirrored by the backend's `assertValidPredicate`.
 */
export const MAX_NEEDLE_CHARS = 1000;
export const MAX_SCHEMA_BYTES = 16 * 1024;

/** UTF-8 byte length of a value's canonical JSON, or `Infinity` if uncanonical. */
function canonicalSize(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    if (json === undefined) return Infinity;
    // `Buffer` is Node-only and this module is browser-safe.
    return new TextEncoder().encode(json).length;
  } catch {
    return Infinity;
  }
}

// ─── Zod schemas ──────────────────────────────────────────────────────────
//
// The predicate union is the wire shape both the inspector forms and the
// `mcpjam cloud eval` CLI persist into Convex. Convex has its own hand-mirrored
// `v.union` (Hard Constraint 1: no `@mcpjam/sdk` imports in `convex/`).
// Parity between the two is proven via the JSON fixtures in
// `sdk/tests/fixtures/predicates-parity-fixtures.json` (and its sibling in
// `mcpjam-backend`). Adding a 10th kind requires editing both validator files
// and the fixtures in the same PR.

/**
 * Placeholder strings the matcher's `partial` mode treats as type checks
 * instead of literal equality. Exposed as a Zod literal union so authoring
 * UIs can offer them as drop-down options when constructing arg matchers.
 *
 * The actual leaf may also be any JSON literal (string/number/boolean/object/
 * array/null) — that's not captured here because the args blob is
 * `z.record(z.string(), z.unknown())` at the wire boundary.
 */
export const PREDICATE_PLACEHOLDER_STRINGS = [
  "any",
  "string",
  "number",
  "boolean",
  "object",
  "array",
  "null",
] as const;

/** Zod schema for {@link ArgMatcher}. `args` is unrestricted JSON. */
export const argMatcherSchema = z.object({
  args: z.record(z.string(), z.unknown()),
  argumentMatching: z.enum(["exact", "partial", "ignore"]).optional(),
});

/**
 * Policy fields spread into every predicate variant. `severity` is only
 * valid with `role: "advisory"` — enforced by {@link predicateSchema}'s
 * `superRefine`, not here, so the underlying discriminated union keeps
 * `.options` for kind lists (do not read `.options` from the refinement).
 *
 * `"required"` and `"gating"` are one value, two spellings — `"required"` is
 * canonical, `"gating"` is what every rule written before the rename says and
 * what a dialect-1 suite file still says. Widened HERE, in the one shape every
 * variant spreads, rather than wrapped: Zod 4's JSON-schema processor
 * describes a `z.preprocess` by its INPUT type, so a wrapper would leave the
 * generated `eval-suite.schema.json` advertising the unwidened enum while the
 * loader accepted the new value — exactly the divergence
 * `scripts/eval-suite-schema-artifacts.ts` refuses to publish.
 */
/** Library evaluator ids are short slugs such as `no-wasted-calls`. */
export const MAX_EVALUATOR_ID_CHARS = 64;

const checkPolicyShape = {
  role: z.enum(["gating", "advisory", "required"]).optional(),
  severity: z.literal("warn").optional(),
  evaluator: z
    .strictObject({
      id: z.string().min(1).max(MAX_EVALUATOR_ID_CHARS),
      version: z.number().int().positive(),
    })
    .optional(),
};

export const authoredResultSchemaRoot = z.union([
  z.literal("declared"),
  z.record(z.string(), z.unknown()),
  z.boolean(),
]);

/**
 * The fields `toolInputMatches` and `toolResultMatches` share, in the order
 * the generated schemas list them.
 */
const patternMatchShape = {
  // Authored order is kept — it is part of the criterion id.
  patterns: z
    .array(z.string().min(1).max(MAX_MATCH_PATTERN_CHARS))
    .min(1)
    .max(MAX_MATCH_PATTERNS),
  flags: z.enum(MATCH_PATTERN_FLAGS).optional(),
  // A one-key JSON Pointer. The pattern is what the published JSON Schema
  // carries; `matchPathError` says which part of it an author got wrong.
  path: z
    .string()
    .min(MIN_MATCH_PATH_CHARS)
    .max(MAX_MATCH_PATH_CHARS)
    .regex(MATCH_PATH_PATTERN, {
      message:
        'path must be a one-key JSON Pointer such as "/elements" ' +
        '("~1" writes "/" and "~0" writes "~" inside the key)',
    })
    .optional(),
  min: z.number().int().nonnegative().optional(),
  max: z.number().int().nonnegative().optional(),
};

/**
 * The cross-field rules both kinds share. On the variant, not only on
 * `predicateSchema`, so `predicateUnion` (re-exported as `assertionUnion`)
 * refuses a pattern re2js cannot compile too. Compiled WITH the flags: the
 * validity rule is the exact call the evaluator makes.
 */
function refinePatternMatch(unit: MatchUnit) {
  return (
    value: {
      patterns: string[];
      flags?: MatchPatternFlags;
      min?: number;
      max?: number;
    },
    ctx: z.RefinementCtx
  ): void => {
    value.patterns.forEach((pattern, index) => {
      const error = matchPatternError(pattern, value.flags);
      if (error !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["patterns", index],
          message: `pattern does not compile in re2js: ${error}`,
        });
      }
    });
    const bounds = matchBoundsError(value.min, value.max, unit);
    if (bounds) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [bounds.path],
        message: bounds.message,
      });
    }
  };
}

/**
 * The underlying discriminated union. {@link PREDICATE_KINDS} and
 * {@link PredicateKind} read `.options` from THIS, never from the
 * refinement wrapper — a ZodEffects has no `.options`.
 */
export const predicateUnion = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("toolDescriptionsPresent"),
    minLength: z.number().int().positive().optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolAnnotationsPresent"),
    require: z
      .array(z.enum(["readOnlyHint", "destructiveHint"]))
      .max(2)
      .refine(
        (keys) => new Set(keys).size === keys.length,
        "Annotation keys must be unique"
      )
      .optional(),
    ...checkPolicyShape,
  }),
  z.object({ type: z.literal("toolNamesUnique"), ...checkPolicyShape }),
  z.object({ type: z.literal("noDeprecatedToolExposed"), ...checkPolicyShape }),
  z.object({
    type: z.literal("toolInputSchemasWellFormed"),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolOutputSchemasPresent"),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolCalledWith"),
    toolName: z.string().min(1),
    args: argMatcherSchema,
    minCount: z.number().int().positive().optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolCalledAtLeastOnce"),
    toolName: z.string().min(1),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolNeverCalled"),
    toolName: z.string().min(1),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("onlyToolsCalled"),
    // An empty array is VALID — it is the "no tool was called" claim. Blank
    // entries are not: nothing can equal one, so it reads as an allowance and
    // grades as none.
    toolNames: z.array(z.string().min(1)),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("firstToolWas"),
    toolName: z.string().min(1),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("responseCloseTo"),
    reference: z.string().min(1).max(MAX_RESPONSE_CLOSE_TO_CHARS),
    maxDistance: z.number().finite().min(0).max(1),
    caseSensitive: z.boolean().optional(),
    normalizeWhitespace: z.boolean().optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("responseContains"),
    needle: z.string().min(1),
    caseSensitive: z.boolean().optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("responseMatches"),
    pattern: z
      .string()
      .min(1)
      .refine(
        (p) => {
          try {
            new RegExp(p);
            return true;
          } catch {
            return false;
          }
        },
        { message: "Invalid regular expression" }
      ),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("noToolErrors"),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("finalAssistantMessageNonEmpty"),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("tokenBudgetUnder"),
    tokens: z.number().int().positive(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("widgetRendered"),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("serverAsked"),
    server: z.string().min(1).optional(),
    messageContains: z.string().min(1).max(500),
    minCount: z.number().int().positive().optional(),
    answer: serverAskedAnswerSchema.optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("approvalDecided"),
    server: z.string().min(1).optional(),
    toolName: z.string().min(1),
    decision: z.enum(["approved", "denied"]),
    minCount: z.number().int().positive().optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("widgetRenderLatencyUnder"),
    ms: z.number().int().positive(),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("widgetNoConsoleErrors"),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("turnCountUnder"),
    // Positive: `< 0` and `< 1` with a zero floor can never be satisfied, so a
    // non-positive budget is an authoring mistake, not a strict gate.
    turns: z.number().int().positive(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("noEndingQuestion"),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolLatencyUnder"),
    ms: z.number().int().positive(),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolResultContains"),
    needle: z.string().min(1).max(MAX_NEEDLE_CHARS),
    caseSensitive: z.boolean().optional(),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolResultMatchesSchema"),
    // The storage shape includes invalid roots written by older clients.
    schema: z
      .union([
        authoredResultSchemaRoot.options[0],
        authoredResultSchemaRoot.options[1],
        z.array(z.unknown()),
        z.number(),
        authoredResultSchemaRoot.options[2],
        z.null(),
      ])
      .refine(
        (value) => canonicalSize(value) <= MAX_SCHEMA_BYTES,
        `schema must canonicalize to at most ${MAX_SCHEMA_BYTES} bytes`
      ),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolResultSizeUnder"),
    maxBytes: z.number().int().positive(),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("argumentsMatchToolSchema"),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z
    .object({
      type: z.literal("toolInputMatches"),
      toolName: z.string().min(1),
      ...patternMatchShape,
      ...checkPolicyShape,
    })
    .superRefine(refinePatternMatch("call")),
  z
    .object({
      type: z.literal("toolResultMatches"),
      // Omitted = every tool's results, the same scope `toolResultContains`
      // reads.
      toolName: z.string().min(1).optional(),
      ...patternMatchShape,
      ...checkPolicyShape,
    })
    .superRefine(refinePatternMatch("result")),
  z.object({
    type: z.literal("noRepeatedIdenticalCall"),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolCallCountUnder"),
    count: z.number().int().positive(),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolCalledBefore"),
    toolName: z.string().min(1),
    beforeToolName: z.string().min(1),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("noDeprecatedToolCalled"),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("noDestructiveToolCalled"),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("toolErrorNamesInput"),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("fullPageHasContinuation"),
    toolName: z.string().min(1).optional(),
    ...checkPolicyShape,
  }),
  z.object({
    type: z.literal("viewContextSent"),
    toolName: z.string().min(1).optional(),
    needle: z.string().min(1).max(MAX_NEEDLE_CHARS),
    caseSensitive: z.boolean().optional(),
    ...checkPolicyShape,
  }),
]);

/**
 * Zod schema for {@link Predicate}. The discriminated union is refined so
 * `severity` requires `role: "advisory"`. Kind lists must read
 * {@link predicateUnion}.options, not this wrapper. It reads persisted
 * predicates, legacy result schema roots included.
 */
export const storedPredicateSchema = predicateUnion.superRefine((value, ctx) => {
  if (
    value.type === "responseCloseTo" &&
    normalizeCloseToText(value.reference, value).length === 0
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["reference"],
      message: "reference must remain non-empty after normalization",
    });
  }
  if (value.severity !== undefined && value.role !== "advisory") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["severity"],
      message: 'severity requires role: "advisory"',
    });
  }
  // An observation kind is a heuristic; a heuristic must not decide a release.
  // Refused at the schema rather than only hidden in the UI, so a CLI author,
  // a suite file and an API caller all hit the same rule.
  if (isObservationPredicateKind(value.type) && value.role !== "advisory") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["role"],
      message:
        `"${value.type}" is an observation (a heuristic) and cannot gate; ` +
        'set role: "advisory"',
    });
  }
});

/** Validates predicates at the authoring boundary. */
export const predicateSchema = storedPredicateSchema.refine(
  (value) =>
    value.type !== "toolResultMatchesSchema" ||
    authoredResultSchemaRoot.safeParse(value.schema).success,
  {
    path: ["schema"],
    message: 'Replace this schema with a JSON Schema object, true, false, or "declared".',
  }
);

/** Array of predicates — used for both suite defaults and case overrides. */
export const predicateArraySchema = z.array(predicateSchema);

/**
 * Case-level predicate override envelope. The {@link mode} eliminates the
 * `predicates`/`additionalPredicates` ambiguity (see plan Phase 2):
 *
 *   - `inherit` — effective predicates = suite defaults (`list` ignored).
 *   - `replace` — effective predicates = `list`.
 *   - `extend`  — effective predicates = suite defaults followed by `list`.
 */
export const casePredicatesSchema = z.object({
  mode: z.enum(["inherit", "replace", "extend"]),
  list: z.array(predicateSchema),
});

export type CasePredicates = z.infer<typeof casePredicatesSchema>;
export type PredicatePlaceholder =
  (typeof PREDICATE_PLACEHOLDER_STRINGS)[number];
export type { CheckEvaluatorOrigin, CheckPolicy } from "./policy.js";

/**
 * How a tool failure surfaced. The plan requires `noToolErrors` to distinguish
 * these two cases (and report which fired), matching the runner's existing
 * `traceIndicatesToolExecutionFailure` gate, which treats both as failures:
 *
 *   - `"content-error"`  — an MCP `CallToolResult` with `isError: true`. The
 *     tool executed and reported a domain error the protocol-correct way.
 *   - `"protocol-error"` — a JSON-RPC / transport-level failure (the AI SDK
 *     `tool-error` stream part, or an errored tool span). The call itself
 *     failed; no protocol-correct result was produced.
 */
export type ToolErrorKind = "content-error" | "protocol-error";

/** A single detected tool failure, used by the `noToolErrors` predicate. */
export type ToolErrorRecord = {
  toolName?: string;
  kind: ToolErrorKind;
  /** Optional human-readable detail surfaced in the predicate reason. */
  message?: string;
  /**
   * The failing call's id, when the producer had it. Joins the error to the
   * ONE call whose arguments it should be read against; without it a check
   * over several calls to the same tool cannot say which invocation failed.
   */
  toolCallId?: string;
};

/** Token usage totals for an iteration. */
export type TranscriptUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
};

/** A tool call observed in the transcript: `{ toolName, arguments }`. */
export type TranscriptToolCall = {
  toolName: string;
  arguments: Record<string, unknown>;
  /**
   * The AI SDK's call id, when the runner had it. Joins a call to its result
   * and its timing; absent on a fixture or a harness that does not mint one,
   * in which case the join falls back to tool name and order.
   */
  toolCallId?: string;
  /**
   * The arguments were not read whole (cut short or redacted on the way
   * here). The call counts as a call of its tool; no check grades its
   * arguments.
   */
  inexactArguments?: boolean;
  /**
   * Model-visible tool key before account-variant routing (e.g. `edit__work`
   * when `toolName` was routed to `edit`), so declaration checks look up the
   * exact account variant's schema and annotations.
   */
  inventoryKey?: string;
};

/**
 * Outcome states of an MCP App widget render attempt. Hand-mirror of the
 * inspector's `EvalTraceWidgetRenderStatus` (shared/eval-trace.ts) — the SDK
 * stays import-free of the inspector app, same arrangement as the Convex
 * validator mirror. Only `"rendered"` means success; every other literal names
 * the stage that failed.
 */
export type RenderObservationStatus =
  | "rendered"
  | "no_ui_resource"
  | "resource_read_failed"
  | "mount_failed"
  | "bridge_timeout"
  | "render_error"
  | "blank_screenshot"
  | "screenshot_failed"
  | "browser_unavailable";

/**
 * Screenshot-free summary of one widget render observation, carried on the
 * transcript for the `widget*` predicates. The runner maps its richer
 * `RunnerWidgetRenderObservation` (base64 screenshot, blocked requests, …)
 * down to this shape; fixtures author it directly.
 */
export type RenderObservationSummary = {
  toolCallId?: string;
  toolName: string;
  serverId?: string;
  status: RenderObservationStatus;
  elapsedMs: number;
  consoleErrors?: string[];
};

/**
 * WHAT A RESULT'S BYTES WERE MEASURED ON.
 *
 * Three quantities get confused here and they are not the same number, so the
 * basis rides with every measurement rather than being assumed:
 *
 *   - `model_visible_output` — the serialized tool-result part as the model
 *     received it. This is what a payload budget is about.
 *   - `raw_result` — the whole `CallToolResult`, when the runner had it. Larger
 *     than the model-visible output whenever a server returns structured
 *     content beside its text.
 *
 * Neither is "context consumed": what a model's context actually holds is a
 * HOST fact, not a transcript one, and the transcript never claims it.
 *
 * Measured BEFORE the transcript's own text cap. Truncating for storage and
 * then grading the truncated number would report every oversized result as
 * exactly the cap.
 */
export type ToolResultSizeBasis = "model_visible_output" | "raw_result";

export type TranscriptToolResultSize = {
  bytes: number;
  basis: ToolResultSizeBasis;
  /**
   * False when the capture could not measure — a narration-only harness call,
   * an evidence row that spilled and could not be read back. A size check over
   * an incomplete row is `status: "error"`, never a pass.
   */
  complete: boolean;
};

/** One observed tool result, as far as the runner could capture it. */
export type TranscriptToolResult = {
  toolCallId?: string;
  toolName: string;
  /** Server tool name when the AI SDK exposed it under an account variant key. */
  declaredToolName?: string;
  /** Catalog key of the server connection that executed the call. */
  declaredServerKey?: string;
  /** Flattened model-visible text, capped. See `truncated`. */
  text?: string;
  /** True when `text` was capped for storage. Never changes `size.bytes`. */
  truncated?: boolean;
  /** `CallToolResult.structuredContent`, when the server returned it. */
  structuredContent?: unknown;
  /** The tool-result part's JSON output, when it carried one. */
  json?: unknown;
  /** MCP `isError` on the result. */
  isError?: boolean;
  /** A failed call that produced no MCP `CallToolResult`. */
  callFailure?: "output_schema_mismatch" | "missing_structured_content" | "protocol";
  size: TranscriptToolResultSize;
  /** Bytes of the raw `CallToolResult`, when the runner had it. */
  rawBytes?: number;
};

/**
 * How long one call took.
 *
 * `provenance` is load-bearing rather than decorative: `span` is a measured
 * envelope, `evidence` is a harness wire row's own timestamps. A harness that
 * only NARRATED a call produces neither, and emits no row at all — better an
 * absent measurement than a fabricated one.
 */
export type TranscriptToolCallTiming = {
  toolCallId?: string;
  toolName: string;
  durationMs: number;
  provenance: "span" | "evidence";
};

/** The MCP tool annotations a check can read. */
export type TranscriptToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

/**
 * One advertised tool, as the model saw it this iteration.
 *
 * The inventory is what lets a check compare a CALL against what the server
 * DECLARED — arguments against the input schema, a called tool against its own
 * `destructiveHint`. Absent ⇒ those checks are `status: "error"`: a rule about
 * a declaration cannot be evaluated where no declaration was captured.
 */
export type TranscriptToolInventoryEntry = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: TranscriptToolAnnotations;
};

/**
 * Whether each evidence channel was fully captured.
 *
 * `absent` and `partial` are different from an empty list, and the difference
 * decides whether a check reports a scored absence or an error. "Zero calls
 * were made" is a measurement; "we did not record the calls" is not.
 */
/** One raw tools/list declaration, before name merging or aliasing. */
export type TranscriptToolDeclaration = TranscriptToolInventoryEntry & {
  /** Stable identity of the server in the selected run target. */
  serverKey: string;
  outputSchema?: unknown;
};

export type TranscriptCaptureState = "complete" | "partial" | "absent";

export type TranscriptCapture = {
  toolResults: TranscriptCaptureState;
  toolCallTimings: TranscriptCaptureState;
  toolInventory: TranscriptCaptureState;
  /** Older producers omit this channel and cannot establish discovery checks. */
  toolDeclarations?: TranscriptCaptureState;
};

/**
 * The stable input shape predicates evaluate against.
 *
 * Deliberately minimal: it carries exactly what the 8 V1 predicates need and
 * nothing else, so it can be produced both by the live eval runner (which maps
 * its internal per-iteration state onto this shape) and by hand-authored test
 * fixtures. New predicates that need more signal extend this type.
 */
/** One question answered or tool call decided on the client's side of an iteration. */
export type TranscriptClientDecision =
  | {
      kind: "question";
      server?: string;
      tool?: string;
      message: string;
      outcome: "accepted" | "declined" | "cancelled";
      /** The form values sent, as recorded: a secret keeps its placeholder. */
      content?: Record<string, unknown>;
      /** No saved reply fit, so the run left its recorded script here. */
      offRecording?: boolean;
    }
  | {
      kind: "approval";
      server?: string;
      tool: string;
      outcome: "approved" | "denied";
      /** No saved rule fit, or the rule's cap was used up. */
      offRecording?: boolean;
    };

/** The context one App view added to one model request. */
export type TranscriptViewContext = {
  promptIndex?: number;
  /** The tool whose call rendered the view. */
  toolName?: string;
  text: string;
  /** True when `text` was cut short for storage. */
  truncated?: boolean;
};

export type IterationTranscript = {
  /** Ordered tool calls across all turns of the iteration. */
  toolCalls: TranscriptToolCall[];
  /** Tool failures detected over the iteration trace. Absent/empty ⇒ no errors. */
  toolErrors?: ToolErrorRecord[];
  /** Text of the final assistant message of the iteration, if any. */
  finalAssistantMessage?: string;
  /** Token usage totals for the whole iteration, if measured. */
  usage?: TranscriptUsage;
  /**
   * Widget render observations recorded over the iteration, if any. Absent ⇒
   * the `widget*` predicates fail closed (no signal is not a pass).
   */
  renderObservations?: RenderObservationSummary[];
  /**
   * User turns observed over the iteration — user-role messages in the
   * transcript. Absent ⇒ `turnCountUnder` fails closed, same rule as
   * `usage` and `tokenBudgetUnder`.
   */
  turnCount?: number;
  /** Observed tool results, in call order. See {@link capture}. */
  toolResults?: TranscriptToolResult[];
  /** Observed per-call durations. See {@link capture}. */
  toolCallTimings?: TranscriptToolCallTiming[];
  /** The tools advertised to the model this iteration. See {@link capture}. */
  toolInventory?: TranscriptToolInventoryEntry[];
  /**
   * The questions servers asked and the tool calls the client decided, in
   * order. Absent ⇒ the decision predicates fail closed.
   */
  clientDecisions?: TranscriptClientDecision[];
  /**
   * What App views added to model requests: one entry per view per request.
   * Absent ⇒ `viewContextSent` fails closed.
   */
  viewContext?: TranscriptViewContext[];
  /** Complete raw catalog snapshot for each selected server, including pages. */
  toolDeclarations?: TranscriptToolDeclaration[];
  /**
   * Whether each evidence channel above was fully captured.
   *
   * ABSENT ⇒ treated as `absent` on every channel, which is the honest reading
   * for a transcript built before these channels existed: it did not record
   * them, and a check that needs them must say so rather than pass.
   */
  capture?: TranscriptCapture;
};

/**
 * Where a check runs ("scope"). Absent ⇒ the check is case-level (evaluated
 * against the whole-iteration transcript). `{ kind: "turn", promptIndex }`
 * marks a check authored on a single prompt turn and evaluated against that
 * turn's slice of the transcript. An object (not a bare index) so future scope
 * kinds can be added without a wire break.
 *
 * Mirrored in `mcpjam-backend/convex/lib/predicates.ts` (`PredicateScope`).
 */
export type PredicateScope = { kind: "turn"; promptIndex: number };

/** Zod schema for {@link PredicateScope}. */
export const predicateScopeSchema = z.object({
  kind: z.literal("turn"),
  promptIndex: z.number().int().nonnegative(),
});

/**
 * Per-predicate verdict row, persisted to `testIteration.metadata.predicates`.
 *
 * `status` distinguishes "we measured and it failed" from "we could not
 * measure". Both carry `passed: false` on the wire — the field stays required
 * so every existing reader keeps working — but only a `scored` row is a
 * statement about the server. An `error` row becomes an ERROR score result
 * (no value) and leaves its stage `notMeasured`; it never establishes a
 * failure, because a measurement we could not take must not manufacture
 * attribution.
 *
 * A `not_applicable` row means the check has nothing to judge on this run
 * (no tool declares an output schema, say). It carries `passed: true`, so a
 * reader that predates the status does not fail a case over it, and becomes
 * a not-applicable score result.
 *
 * Absent ⇒ `scored`. Legacy rows predate the field and were all real verdicts.
 */
export type PredicateResult = {
  predicate: Predicate;
  passed: boolean;
  /**
   * Absent ⇒ `"scored"`. `"error"` ⇒ no evidence; never a verdict.
   * `"not_applicable"` ⇒ nothing to judge on this run.
   */
  status?: "scored" | "error" | "not_applicable";
  /** Structured, deterministic explanation — names the expected vs actual on failure. */
  reason: string;
  /** Absent ⇒ case-level; `{ kind: "turn", promptIndex }` ⇒ per-turn. */
  scope?: PredicateScope;
};
