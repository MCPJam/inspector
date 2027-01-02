import Conformance.EventsCursorProbe

/-!
# events-4 · a request with no `cursor` is not refused

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 680:

> A sender MAY omit the field in place of writing `null`, and a receiver MUST
> NOT fail because it is missing.

**The check.** It sends each call the event type offers twice: with
`cursor: null` (the control) and with no `cursor` (the probe,
`EventsCursorProbe.lean`). A refusal is "because it is missing" only when the
control was accepted, so a refused probe is sent again after a second control.

**What is proved here.** A mode fails exactly when the control is accepted and
the probe refused (`leg_failed_iff`), and a server that refuses both is never
failed (`refusing_both_is_not_failed`).
-/

namespace Conformance.Events4

open EventsCursorProbe

inductive Answer where
  /-- A result, or an open stream. -/
  | accepted
  /-- A JSON-RPC error, twice, while the control kept working. -/
  | refused
  | unclear
  deriving DecidableEq, Repr

def Answer.wire : Answer → String
  | .accepted => "accepted"
  | .refused => "refused"
  | .unclear => "unclear"

def gradeLeg (leg : Leg Answer) : Verdict :=
  match leg.control, leg.probe with
  | .accepted, .accepted => .passed
  | .accepted, .refused => .failed
  | _, _ => .couldNotRun

def grade (legs : List (Leg Answer)) : Verdict :=
  Verdict.combine (legs.map gradeLeg)

theorem leg_failed_iff (leg : Leg Answer) :
    gradeLeg leg = .failed ↔ leg.control = .accepted ∧ leg.probe = .refused := by
  rcases leg with ⟨mode, control, probe⟩
  cases control <;> cases probe <;> simp [gradeLeg]

theorem leg_passed_iff (leg : Leg Answer) :
    gradeLeg leg = .passed ↔ leg.control = .accepted ∧ leg.probe = .accepted := by
  rcases leg with ⟨mode, control, probe⟩
  cases control <;> cases probe <;> simp [gradeLeg]

theorem failed_iff (legs : List (Leg Answer)) :
    grade legs = .failed ↔ ∃ leg ∈ legs, gradeLeg leg = .failed := by
  simp [grade, Verdict.combine_failed_iff]

theorem refusing_both_is_not_failed (mode : Mode) (probe : Answer) :
    gradeLeg ⟨mode, .refused, probe⟩ = .couldNotRun := by
  cases probe <;> rfl

/-! ## Fixtures -/

structure Fixture where
  id : String
  legs : List (Leg Answer)
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "every-mode-accepts-it",
    legs := [⟨.poll, .accepted, .accepted⟩, ⟨.push, .accepted, .accepted⟩,
      ⟨.webhook, .accepted, .accepted⟩],
    expected := .passed },
  { id := "poll-refuses-it",
    legs := [⟨.poll, .accepted, .refused⟩, ⟨.push, .accepted, .accepted⟩],
    expected := .failed },
  { id := "stream-refuses-it",
    legs := [⟨.poll, .accepted, .accepted⟩, ⟨.push, .accepted, .refused⟩],
    expected := .failed },
  { id := "subscribe-refuses-it", legs := [⟨.webhook, .accepted, .refused⟩],
    expected := .failed },
  { id := "webhook-refuses-both",
    legs := [⟨.poll, .accepted, .accepted⟩, ⟨.webhook, .refused, .unclear⟩],
    expected := .passed },
  { id := "every-mode-refuses-both", legs := [⟨.poll, .refused, .unclear⟩],
    expected := .couldNotRun },
  { id := "refused-once-then-accepted", legs := [⟨.poll, .accepted, .unclear⟩],
    expected := .couldNotRun },
  { id := "no-answer", legs := [⟨.push, .unclear, .unclear⟩], expected := .couldNotRun },
  { id := "no-mode-could-be-tried", legs := [], expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = grade f.legs := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun], ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-4.test.ts` replays -/

def table : RuleTable :=
  { file := "events-4.json",
    json := tableJson "events-4" sources [probesField]
      (fixtures.map fun f => legsRow Answer.wire f.id f.legs f.expected) }

end Conformance.Events4
