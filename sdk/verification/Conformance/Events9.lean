import Conformance.EventsWebhookProbe

/-!
# events-9 · a callback URL that is not `https` is refused

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 622:

> Callback URLs MUST use `https://`. Servers MUST reject `events/subscribe`
> with a non-`https` `delivery.url` (`InvalidParams`).

**The check.** After a normal subscribe it sends the same request with `http:`
in place of `https:`.

**What is proved here.** The probe differs only in the scheme
(`probe_changes_only_the_scheme`). The server fails exactly when the normal
request works and the `http://` one is accepted or refused with another code
(`failed_iff`).
-/

namespace Conformance.Events9

open EventsWebhookProbe

def probe : Request := { subscribe with scheme := .http }

theorem probe_changes_only_the_scheme : { probe with scheme := .https } = subscribe := rfl

/-! ## Grading -/

structure Observation where
  /-- The scheme of the receiver's own URL. A receiver with no `https` URL
  sends the same request twice, so a server that keeps the rule refuses both. -/
  scheme : Scheme
  control : Reply
  probe : Reply
  deriving DecidableEq, Repr

def grade (o : Observation) : Verdict :=
  withControl o.control (gradeRefusal invalidParams o.probe)

theorem failed_iff (o : Observation) :
    grade o = .failed ↔ o.control = .accepted ∧
      (o.probe = .accepted ∨ ∃ code, code ≠ invalidParams ∧ o.probe = .refused code) := by
  rw [grade, withControl_failed_iff, gradeRefusal_failed_iff]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "refused-as-invalid",
    observation := ⟨.https, .accepted, .refused invalidParams⟩, expected := .passed },
  { id := "accepted", observation := ⟨.https, .accepted, .accepted⟩, expected := .failed },
  { id := "refused-as-a-callback-problem",
    observation := ⟨.https, .accepted, .refused callbackEndpointError⟩,
    expected := .failed },
  { id := "unclear", observation := ⟨.https, .accepted, .unclear⟩,
    expected := .couldNotRun },
  { id := "refuses-the-normal-request",
    observation := ⟨.https, .refused forbidden, .unclear⟩, expected := .couldNotRun },
  { id := "the-receiver-has-no-https",
    observation := ⟨.http, .refused invalidParams, .unclear⟩, expected := .couldNotRun },
  { id := "the-receiver-has-no-https-and-it-is-accepted",
    observation := ⟨.http, .accepted, .accepted⟩, expected := .failed }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun], ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-9.test.ts` replays -/

def sources : List SpecSource := [
  eventsSpec "622" "ce03945f3d9c3626cbc181b1030f69768d240264b2fcfd7f9118d209ec391c64",
  invalidParamsSource
]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("scheme", jsonString f.observation.scheme.wire),
      ("control", f.observation.control.json 8),
      ("probe", f.observation.probe.json 8)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-9.json",
    json := tableJson "events-9" sources [probesField [subscribe, probe]]
      (fixtures.map Fixture.json) }

end Conformance.Events9
