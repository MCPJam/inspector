import Conformance.EventsFailedDelivery

/-!
# events-15 · an event answered with 413 is not sent again

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 646:

> Receivers and intermediaries MAY reject larger bodies with `413 Payload Too
> Large`. Servers MUST treat `413` as a non-retryable failure for that event.

**The check.** `EventsFailedDelivery` with status `413`. The proofs there are
all this rule needs: only sending the event again fails it, and a pass needs a
server that is seen to retry another one.
-/

namespace Conformance.Events15

open EventsFailedDelivery

structure Fixture where
  id : String
  refused : Refused
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "not-sent-again", refused := ⟨false, true⟩, expected := .passed },
  { id := "sent-again", refused := ⟨true, true⟩, expected := .failed },
  { id := "sent-again-before-the-other-one", refused := ⟨true, false⟩, expected := .failed },
  { id := "server-never-retries", refused := ⟨false, false⟩, expected := .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = gradeRefused f.refused := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-15.test.ts` replays -/

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 f.refused.fields),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-15.json",
    json := tableJson "events-15" [
        eventsSpec "646" "a0e4f159a457a7b32a5dd24d1163f1bdc32c9673d379db466c8002ffceb49ba6"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events15
