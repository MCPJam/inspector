import Conformance.EventsWebhookProbe

/-!
# events-7 · no subscription without an expiry unless the client asked

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 461:

> `refreshBefore: null` grants **no expiry**. […] A server MUST NOT return
> `null` unless the client suggested `ttlMs: null`, because no expiry exceeds
> every finite suggestion.

Line 460: "Omitting the field means \"server default\"", so leaving `ttlMs` out
does not ask for no expiry either.

**The check.** It subscribes twice, to two callback URLs: with `ttlMs` a number
and with no `ttlMs`. Neither suggests `null`, so neither may get `null`.

**What is proved here.** The rule fails exactly when one of the two grants is
`null` (`failed_iff`). How long a finite grant is never matters.
-/

namespace Conformance.Events7

open EventsWebhookProbe

/-- What `refreshBefore` said. -/
inductive Grant where
  | date
  | null
  /-- Neither: missing, or not a date. That breaks another line of the spec. -/
  | other
  /-- The server made no subscription. -/
  | noGrant
  deriving DecidableEq, Repr

def Grant.wire : Grant → String
  | .date => "date"
  | .null => "null"
  | .other => "other"
  | .noGrant => "no-grant"

structure Observation where
  /-- With `ttlMs` a number. -/
  suggested : Grant
  /-- With no `ttlMs`. -/
  omitted : Grant
  deriving DecidableEq, Repr

def gradeGrant : Grant → Verdict
  | .date => .passed
  | .null => .failed
  | .other | .noGrant => .couldNotRun

def grade (o : Observation) : Verdict :=
  gradeAll [gradeGrant o.suggested, gradeGrant o.omitted]

theorem failed_iff (o : Observation) :
    grade o = .failed ↔ o.suggested = .null ∨ o.omitted = .null := by
  rcases o with ⟨suggested, omitted⟩
  cases suggested <;> cases omitted <;> decide

theorem passed_iff (o : Observation) :
    grade o = .passed ↔ o.suggested = .date ∧ o.omitted = .date := by
  rcases o with ⟨suggested, omitted⟩
  cases suggested <;> cases omitted <;> decide

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "both-expire", observation := ⟨.date, .date⟩, expected := .passed },
  { id := "null-for-a-number", observation := ⟨.null, .date⟩, expected := .failed },
  { id := "null-when-left-out", observation := ⟨.date, .null⟩, expected := .failed },
  { id := "null-both-times", observation := ⟨.null, .null⟩, expected := .failed },
  { id := "null-and-a-refusal", observation := ⟨.null, .noGrant⟩, expected := .failed },
  { id := "one-is-not-a-date", observation := ⟨.date, .other⟩, expected := .couldNotRun },
  { id := "one-is-refused", observation := ⟨.noGrant, .date⟩, expected := .couldNotRun },
  { id := "both-are-refused", observation := ⟨.noGrant, .noGrant⟩, expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun], ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-7.test.ts` replays -/

def sources : List SpecSource := [
  eventsSpec "461" "7a16b1610d6c9f1ce7caabc37a0499bcc8fa44c6aa809420e35e6f2c37231ead"
]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("suggested", jsonString f.observation.suggested.wire),
      ("omitted", jsonString f.observation.omitted.wire)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-7.json",
    json := tableJson "events-7" sources [] (fixtures.map Fixture.json) }

end Conformance.Events7
