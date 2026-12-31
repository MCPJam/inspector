import Conformance.EventsSetup

/-!
# events-20 · `webhook-id` is not made from the `eventId`

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 626:

> `webhook-id` identifies the delivered message. The server generates it: it is
> high-entropy, unique per message (one event on one subscription, or one control
> envelope), reused across retries of that message […]. It MUST NOT be derived
> from `eventId`, which comes from the upstream, may not be header-safe, and is
> shared by every subscription the event matches.

**The check.** Two subscriptions get one event, and their `webhook-id` values are
compared with each other and with the `eventId`.

**What is proved here.** Two subscriptions with one `webhook-id` always fail
(`same_id_fails`): that is a copy, a hash or any other function of the `eventId`
alone. A `webhook-id` with the `eventId` inside fails only when the `eventId` is
too long to be there by chance (`failed_iff`). The `eventId` may be changed to fit
a header: when it is not there as it is, the check looks for its letters and
digits, if there are at least `minTellingLength`. An id made from the `eventId`
*and* the subscription, by a hash or an encoding such as Base64, is not looked
for, so it passes.
-/

namespace Conformance.Events20

/-- A shorter `eventId` can be inside a random `webhook-id` by chance. -/
def minTellingLength : Nat := 6

structure Observation where
  /-- How many characters of the `eventId` were looked for: all, or only its
  letters and digits. -/
  eventIdLength : Nat
  /-- Both subscriptions got this event with one `webhook-id`. -/
  sameWebhookId : Bool
  /-- How many of the two `webhook-id` values contain the `eventId`. -/
  containing : Nat
  deriving DecidableEq, Repr

def grade (o : Observation) : Verdict :=
  if o.sameWebhookId then .failed
  else if o.containing = 0 then .passed
  else if o.eventIdLength ≥ minTellingLength then .failed
  else .couldNotRun

theorem same_id_fails (length containing : Nat) :
    grade ⟨length, true, containing⟩ = .failed := by
  simp [grade]

theorem failed_iff (o : Observation) :
    grade o = .failed ↔
      o.sameWebhookId = true ∨
        o.containing ≠ 0 ∧ o.eventIdLength ≥ minTellingLength := by
  rcases o with ⟨length, same, containing⟩
  cases same <;> by_cases c : containing = 0 <;>
    by_cases l : length ≥ minTellingLength <;> simp [grade, c, l]

theorem passed_iff (o : Observation) :
    grade o = .passed ↔ o.sameWebhookId = false ∧ o.containing = 0 := by
  rcases o with ⟨length, same, containing⟩
  cases same <;> by_cases c : containing = 0 <;>
    by_cases l : length ≥ minTellingLength <;> simp [grade, c, l]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "two-ids-of-their-own", observation := ⟨36, false, 0⟩, expected := .passed },
  { id := "the-event-id-itself", observation := ⟨36, true, 2⟩, expected := .failed },
  { id := "a-hash-of-the-event-id", observation := ⟨36, true, 0⟩, expected := .failed },
  { id := "the-event-id-and-the-subscription", observation := ⟨36, false, 2⟩,
    expected := .failed },
  { id := "the-event-id-in-one-of-them", observation := ⟨36, false, 1⟩,
    expected := .failed },
  { id := "six-characters-are-enough", observation := ⟨6, false, 1⟩,
    expected := .failed },
  { id := "five-can-be-chance", observation := ⟨5, false, 2⟩, expected := .couldNotRun },
  { id := "a-short-event-id-as-the-webhook-id", observation := ⟨2, true, 2⟩,
    expected := .failed },
  { id := "a-short-event-id-and-two-ids", observation := ⟨2, false, 0⟩,
    expected := .passed }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-20.test.ts` replays -/

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("eventIdLength", toString f.observation.eventIdLength),
      ("sameWebhookId", jsonBool f.observation.sameWebhookId),
      ("containing", toString f.observation.containing)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-20.json",
    json := tableJson "events-20" [
        eventsSpec "626" "2dbac6ea2e0ceec8f91c7ceb2e72a8c674da941937e612206483f9c7e83e9624"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events20
