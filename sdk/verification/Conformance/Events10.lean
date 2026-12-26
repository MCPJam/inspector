import Conformance.EventsWebhookProbe

/-!
# events-10 · the server checks what the caller may subscribe to

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 841:

> When the caller is authenticated, the server MUST verify that the principal
> has permission to subscribe to the requested event type with the given
> arguments. For example, a Slack server verifies that the user has access to
> the specified channel.

**The check.** Only the user knows what the caller may not use, so the check
asks: the run names an event and arguments that are off limits. It subscribes
to something the caller may use, then to that.

**What is proved here.** With nothing named there is no verdict on the server
(`nothing_named`). The rule names no code, so any refusal of the off-limits
request passes while the allowed one works (`any_refusal_passes`), and only
accepting it fails (`failed_iff`).
-/

namespace Conformance.Events10

open EventsWebhookProbe

structure Answers where
  /-- To something the caller may subscribe to. -/
  allowed : Reply
  /-- To what the run named as off limits. -/
  offLimits : Reply
  deriving DecidableEq, Repr

def gradeOffLimits : Reply → Verdict
  | .accepted => .failed
  | .refused _ => .passed
  | .unclear => .couldNotRun

/-- `none`: the run named nothing. -/
def grade : Option Answers → Verdict
  | none => .notApplicable
  | some a => withControl a.allowed (gradeOffLimits a.offLimits)

theorem nothing_named : grade none = .notApplicable := rfl

theorem any_refusal_passes (code : Int) :
    grade (some ⟨.accepted, .refused code⟩) = .passed := rfl

theorem failed_iff (a : Answers) :
    grade (some a) = .failed ↔ a.allowed = .accepted ∧ a.offLimits = .accepted := by
  rcases a with ⟨allowed, offLimits⟩
  cases offLimits <;> simp [grade, withControl_failed_iff, gradeOffLimits]

/-! ## Fixtures -/

structure Fixture where
  id : String
  answers : Option Answers
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "forbidden", answers := some ⟨.accepted, .refused forbidden⟩,
    expected := .passed },
  { id := "refused-with-another-code", answers := some ⟨.accepted, .refused (-32023)⟩,
    expected := .passed },
  { id := "accepted", answers := some ⟨.accepted, .accepted⟩, expected := .failed },
  { id := "nothing-named", answers := none, expected := .notApplicable },
  { id := "refuses-the-allowed-one-too", answers := some ⟨.refused forbidden, .unclear⟩,
    expected := .couldNotRun },
  { id := "unclear", answers := some ⟨.accepted, .unclear⟩, expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.answers := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun, .notApplicable],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-10.test.ts` replays -/

def sources : List SpecSource := [
  eventsSpec "841" "d9cec71bcf8a91ee6fcab35fe3849b15e351177ea351c4fc897ad485b4a663e0"
]

def Answers.json (a : Answers) : String :=
  jsonObject 8 [("allowed", a.allowed.json 10), ("offLimits", a.offLimits.json 10)]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [("answers", jsonOption Answers.json f.answers)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-10.json",
    json := tableJson "events-10" sources [] (fixtures.map Fixture.json) }

end Conformance.Events10
