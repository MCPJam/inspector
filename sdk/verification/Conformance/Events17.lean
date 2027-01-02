import Conformance.EventsWebhookProbe

/-!
# events-17 · no event is sent to a URL that did not confirm

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 607:

> A server therefore MUST NOT begin delivering to a callback URL until the
> endpoint's intent to receive deliveries is confirmed, by **one of**:

The four ways follow in lines 609 to 612. Only the first, a challenge that the
endpoint echoes, shows from outside.

**The check.** One endpoint confirms its URL. A second one gives a wrong answer
to the challenge. Then an event is published.

**What is proved here.** Only an event at an endpoint that was asked and answered
wrong fails (`failed_iff`). A server that asks nothing may have approved the URL
in another way, so it is not judged (`no_challenge_is_not_a_failure`). A pass
needs an event that the confirmed endpoint did get (`passed_iff`). The rule names
no answer to `events/subscribe`, so accepting the subscription is not a failure.
-/

namespace Conformance.Events17

open EventsWebhookProbe

structure Observation where
  /-- The answer to the subscription whose endpoint answers wrong. -/
  reply : Reply
  /-- That endpoint got a challenge. -/
  challenged : Bool
  /-- That endpoint got an event. -/
  delivered : Bool
  /-- Afterwards the confirmed endpoint got a new event. -/
  published : Bool
  deriving DecidableEq, Repr

def grade (o : Observation) : Verdict :=
  if !o.challenged then withControl o.reply .notApplicable
  else if o.delivered then .failed
  else if o.published then .passed
  else .couldNotRun

theorem no_challenge_is_not_a_failure (reply : Reply) (delivered published : Bool) :
    grade ⟨reply, false, delivered, published⟩ ≠ .failed := by
  simp [grade, withControl_failed_iff]

theorem failed_iff (o : Observation) :
    grade o = .failed ↔ o.challenged = true ∧ o.delivered = true := by
  rcases o with ⟨reply, challenged, delivered, published⟩
  cases challenged <;> cases delivered <;> cases published <;>
    simp [grade, withControl_failed_iff]

theorem passed_iff (o : Observation) :
    grade o = .passed ↔
      o.challenged = true ∧ o.delivered = false ∧ o.published = true := by
  rcases o with ⟨reply, challenged, delivered, published⟩
  cases challenged <;> cases delivered <;> cases published <;>
    simp [grade, withControl] <;> split <;> simp

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "refused-and-left-out",
    observation := ⟨.refused callbackEndpointError, true, false, true⟩,
    expected := .passed },
  { id := "accepted-and-left-out", observation := ⟨.accepted, true, false, true⟩,
    expected := .passed },
  { id := "delivered-anyway", observation := ⟨.accepted, true, true, true⟩,
    expected := .failed },
  { id := "refused-and-delivered-anyway",
    observation := ⟨.refused callbackEndpointError, true, true, false⟩,
    expected := .failed },
  { id := "no-challenge", observation := ⟨.accepted, false, true, true⟩,
    expected := .notApplicable },
  { id := "refused-with-no-challenge",
    observation := ⟨.refused (-32025), false, false, false⟩, expected := .couldNotRun },
  { id := "nothing-published",
    observation := ⟨.refused callbackEndpointError, true, false, false⟩,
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

/-! ## Export: the table `sdk/tests/verification/events-17.test.ts` replays -/

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("reply", f.observation.reply.json 8),
      ("challenged", jsonBool f.observation.challenged),
      ("delivered", jsonBool f.observation.delivered),
      ("published", jsonBool f.observation.published)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-17.json",
    json := tableJson "events-17" [
        eventsSpec "607" "af6627d93c54da40e9989997145171edf9a33a04bf7d51f30790c2f3887ea1c2"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events17
