import Conformance.EventsFailedDelivery

/-!
# events-11 · a delivery answered with 410 is not sent again

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 524:

> A receiver that intentionally rejects a delivery and does not want it retried
> […] responds `410 Gone`. The server MUST treat `410` as a non-retryable
> failure for that delivery […], without affecting the subscription itself.

**The check.** After the `410` it waits for the same event, as in
`EventsFailedDelivery`, and then for the next one.

**What is proved here.** Both halves of the rule can fail it (`failed_iff`).
A pass needs both: the event stayed away although this server retries, and the
next one came (`passed_iff`). When no other event was published at all, nothing
shows that the subscription lives on (`no_next_event_is_not_a_failure`).
-/

namespace Conformance.Events11

open EventsFailedDelivery

/-- Where the next event arrived. -/
inductive Next where
  | arrived
  /-- At a second subscription to the same events, but not at this endpoint. -/
  | onlyElsewhere
  | none
  deriving DecidableEq, Repr

def Next.wire : Next → String
  | .arrived => "arrived"
  | .onlyElsewhere => "only-elsewhere"
  | .none => "none"

structure Observation where
  refused : Refused
  next : Next
  deriving DecidableEq, Repr

def grade (o : Observation) : Verdict :=
  match gradeRefused o.refused, o.next with
  | .failed, _ => .failed
  | _, .onlyElsewhere => .failed
  | .passed, .arrived => .passed
  | .passed, .none => .couldNotRun
  | other, _ => other

theorem failed_iff (o : Observation) :
    grade o = .failed ↔ o.refused.resent = true ∨ o.next = .onlyElsewhere := by
  rcases o with ⟨⟨resent, retriesOthers⟩, next⟩
  cases resent <;> cases retriesOthers <;> cases next <;> simp [grade, gradeRefused]

theorem passed_iff (o : Observation) :
    grade o = .passed ↔
      o.refused.resent = false ∧ o.refused.retriesOthers = true ∧ o.next = .arrived := by
  rcases o with ⟨⟨resent, retriesOthers⟩, next⟩
  cases resent <;> cases retriesOthers <;> cases next <;> simp [grade, gradeRefused]

theorem no_next_event_is_not_a_failure (retriesOthers : Bool) :
    grade ⟨⟨false, retriesOthers⟩, .none⟩ ≠ .failed := by
  cases retriesOthers <;> decide

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "not-sent-again-and-the-next-event-came",
    observation := ⟨⟨false, true⟩, .arrived⟩, expected := .passed },
  { id := "sent-again", observation := ⟨⟨true, true⟩, .arrived⟩, expected := .failed },
  { id := "sent-again-before-the-other-one",
    observation := ⟨⟨true, false⟩, .none⟩, expected := .failed },
  { id := "subscription-dropped",
    observation := ⟨⟨false, true⟩, .onlyElsewhere⟩, expected := .failed },
  { id := "subscription-dropped-by-a-server-that-never-retries",
    observation := ⟨⟨false, false⟩, .onlyElsewhere⟩, expected := .failed },
  { id := "server-never-retries",
    observation := ⟨⟨false, false⟩, .arrived⟩, expected := .notApplicable },
  { id := "no-next-event", observation := ⟨⟨false, true⟩, .none⟩,
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun, .notApplicable],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-11.test.ts` replays -/

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6
      (f.observation.refused.fields ++ [("next", jsonString f.observation.next.wire)])),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-11.json",
    json := tableJson "events-11" [
        eventsSpec "524" "2ce5fd7063d12584dd3b2b111f8080a4d76980ba4018a9ef72db59fae624e5b0"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events11
