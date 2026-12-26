import Conformance.EventsWebhookProbe

/-!
# events-23 · the body of a delivery is at most 256 KiB

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 646:

> **Body size.** Servers SHOULD keep delivery bodies at or under 256 KiB […].
> Receivers and intermediaries MAY reject larger bodies with
> `413 Payload Too Large`.

MCPJam's receivers do reject larger ones, at exactly that size, so a body that
is too large shows as a refusal.

**A SHOULD.** `failed` means that the rule is broken. The run reports that as a
warning, never as a failure.

**What is proved here.** One body over the limit is enough to break the rule
(`failed_iff`). A pass needs an event that arrived (`passed_iff`), so a server
that sent nothing never passes.
-/

namespace Conformance.Events23

open EventsWebhookProbe

/-- 256 KiB. -/
def maxBytes : Nat := 262144

structure Observation where
  /-- The answer to `events/subscribe`. -/
  reply : Reply
  /-- The size of the largest event that arrived. -/
  largest : Option Nat
  /-- The receiver refused a body for its size. -/
  tooLarge : Bool
  deriving DecidableEq, Repr

def Observation.over (o : Observation) : Bool :=
  o.tooLarge || o.largest.any (maxBytes < ·)

def grade (o : Observation) : Verdict :=
  if o.over then .failed
  else withControl o.reply (if o.largest.isSome then .passed else .couldNotRun)

theorem over_iff (o : Observation) :
    o.over = true ↔
      o.tooLarge = true ∨ ∃ bytes, o.largest = some bytes ∧ maxBytes < bytes := by
  rcases o with ⟨reply, _ | bytes, tooLarge⟩ <;> simp [Observation.over]

theorem failed_iff (o : Observation) :
    grade o = .failed ↔
      o.tooLarge = true ∨ ∃ bytes, o.largest = some bytes ∧ maxBytes < bytes := by
  rw [← over_iff]
  unfold grade
  by_cases over : o.over = true
  · simp [over]
  · rw [ite_eq_right over, withControl_failed_iff]
    refine ⟨fun h => ?_, fun h => absurd h over⟩
    have := h.2
    split at this <;> cases this

theorem passed_iff (o : Observation) :
    grade o = .passed ↔
      o.reply = .accepted ∧ o.over = false ∧ o.largest.isSome = true := by
  unfold grade withControl
  by_cases over : o.over = true
  · simp [over]
  · rw [ite_eq_right over]
    by_cases accepted : o.reply = .accepted <;>
      by_cases arrived : o.largest.isSome = true <;> simp_all

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "a-small-event", observation := ⟨.accepted, some 300, false⟩,
    expected := .passed },
  { id := "exactly-256-kib", observation := ⟨.accepted, some 262144, false⟩,
    expected := .passed },
  { id := "one-byte-more", observation := ⟨.accepted, some 262145, false⟩,
    expected := .failed },
  { id := "refused-as-too-large", observation := ⟨.accepted, none, true⟩,
    expected := .failed },
  { id := "one-small-and-one-refused", observation := ⟨.accepted, some 300, true⟩,
    expected := .failed },
  { id := "a-challenge-that-is-too-large",
    observation := ⟨.refused callbackEndpointError, none, true⟩, expected := .failed },
  { id := "nothing-delivered", observation := ⟨.accepted, none, false⟩,
    expected := .couldNotRun },
  { id := "subscribe-refused",
    observation := ⟨.refused callbackEndpointError, none, false⟩,
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-23.test.ts` replays -/

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("reply", f.observation.reply.json 8),
      ("largest", jsonOption toString f.observation.largest),
      ("tooLarge", jsonBool f.observation.tooLarge)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-23.json",
    json := tableJson "events-23" [
        eventsSpec "646" "a0e4f159a457a7b32a5dd24d1163f1bdc32c9673d379db466c8002ffceb49ba6"
      ] [shouldField] (fixtures.map Fixture.json) }

end Conformance.Events23
