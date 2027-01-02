import Conformance.EventsWebhookProbe

/-!
# events-19 · every delivery has the three webhook headers

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 626:

> Every delivery MUST include `webhook-id`, `webhook-timestamp` and
> `webhook-signature`.

A `verification` challenge counts too. Line 531:

> Control envelopes are signed and carry the same headers as event deliveries
> (the Standard Webhooks headers and `X-MCP-Subscription-Id`).

**What is proved here.** One left-out header on one POST is enough to fail, also
when it makes the endpoint refuse the challenge and so the subscription
(`failed_iff`). A pass needs an event that arrived (`passed_iff`).
-/

namespace Conformance.Events19

open EventsWebhookProbe

inductive Header where
  | id
  | timestamp
  | signature
  deriving DecidableEq, Repr

def Header.wire : Header → String
  | .id => "webhook-id"
  | .timestamp => "webhook-timestamp"
  | .signature => "webhook-signature"

structure Observation where
  /-- The answer to `events/subscribe`. -/
  reply : Reply
  /-- The headers that some POST to the callback left out. -/
  missing : List Header
  /-- An event arrived. -/
  delivered : Bool
  deriving DecidableEq, Repr

def grade (o : Observation) : Verdict :=
  if o.missing ≠ [] then .failed
  else withControl o.reply (if o.delivered then .passed else .couldNotRun)

theorem failed_iff (o : Observation) : grade o = .failed ↔ o.missing ≠ [] := by
  rcases o with ⟨reply, missing, delivered⟩
  by_cases m : missing = [] <;> cases delivered <;>
    simp [grade, m, withControl_failed_iff]

theorem passed_iff (o : Observation) :
    grade o = .passed ↔
      o.missing = [] ∧ o.reply = .accepted ∧ o.delivered = true := by
  rcases o with ⟨reply, missing, delivered⟩
  by_cases m : missing = [] <;> by_cases r : reply = .accepted <;>
    cases delivered <;> simp [grade, withControl, m, r]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "all-three", observation := ⟨.accepted, [], true⟩, expected := .passed },
  { id := "an-event-without-a-signature",
    observation := ⟨.accepted, [.signature], true⟩, expected := .failed },
  { id := "a-challenge-without-a-signature",
    observation := ⟨.refused callbackEndpointError, [.signature], false⟩,
    expected := .failed },
  { id := "no-id", observation := ⟨.accepted, [.id], false⟩, expected := .failed },
  { id := "no-timestamp", observation := ⟨.accepted, [.timestamp], false⟩,
    expected := .failed },
  { id := "none-of-the-three",
    observation := ⟨.accepted, [.id, .timestamp, .signature], false⟩,
    expected := .failed },
  { id := "nothing-delivered", observation := ⟨.accepted, [], false⟩,
    expected := .couldNotRun },
  { id := "subscribe-refused", observation := ⟨.refused invalidParams, [], false⟩,
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-19.test.ts` replays -/

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("reply", f.observation.reply.json 8),
      ("missing", jsonArray 8 (f.observation.missing.map (jsonString ·.wire))),
      ("delivered", jsonBool f.observation.delivered)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-19.json",
    json := tableJson "events-19" [
        eventsSpec "626" "2dbac6ea2e0ceec8f91c7ceb2e72a8c674da941937e612206483f9c7e83e9624",
        eventsSpec "531" "ddf0a8ef72feb78876e24e28c5180161cc2f7cf46a40ca9f570d118b2b8f89e8"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events19
