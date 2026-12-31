import Conformance.EventsWebhookProbe

/-!
# events-21 · every delivery names its subscription

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 631:

> Deliveries MUST also include `X-MCP-Subscription-Id` (the subscription `id`),
> so that the receiver can select the correct secret without parsing the body.

A `verification` challenge counts too. Line 531:

> Control envelopes are signed and carry the same headers as event deliveries
> (the Standard Webhooks headers and `X-MCP-Subscription-Id`).

**What is proved here.** One POST without the header, or with another value than
the `id` in the subscribe answer, is enough to fail (`failed_iff`). A pass needs
an event that arrived with the right one (`passed_iff`).
-/

namespace Conformance.Events21

open EventsWebhookProbe

/-- The header of one POST, next to the `id` of the subscribe answer. -/
inductive Header where
  | missing
  | same
  | other
  /-- There is a header, and no `id` to compare it with. -/
  | noId
  deriving DecidableEq, Repr

def Header.wire : Header → String
  | .missing => "missing"
  | .same => "same"
  | .other => "other"
  | .noId => "no-id"

structure Post where
  event : Bool
  header : Header
  deriving DecidableEq, Repr

structure Observation where
  /-- The answer to `events/subscribe`. -/
  reply : Reply
  posts : List Post
  deriving DecidableEq, Repr

def Post.wrong (p : Post) : Bool := p.header = .missing || p.header = .other

def grade (o : Observation) : Verdict :=
  if o.posts.any Post.wrong then .failed
  else withControl o.reply
    (if o.posts.any (·.header = .noId) then .couldNotRun
     else if o.posts.any Post.event then .passed
     else .couldNotRun)

theorem failed_iff (o : Observation) :
    grade o = .failed ↔ ∃ p ∈ o.posts, p.header = .missing ∨ p.header = .other := by
  have wrong : o.posts.any Post.wrong = true ↔
      ∃ p ∈ o.posts, p.header = .missing ∨ p.header = .other := by
    simp [List.any_eq_true, Post.wrong]
  rw [← wrong]
  unfold grade
  by_cases w : o.posts.any Post.wrong = true
  · rw [ite_eq_left w]
    simp [w]
  · rw [ite_eq_right w, withControl_failed_iff]
    refine ⟨fun h => ?_, fun h => absurd h w⟩
    have := h.2
    split at this
    · cases this
    · split at this <;> cases this

theorem passed_iff (o : Observation) :
    grade o = .passed ↔
      o.reply = .accepted ∧ (∀ p ∈ o.posts, p.header = .same) ∧
        ∃ p ∈ o.posts, p.event = true := by
  unfold grade withControl
  constructor
  · intro h
    split at h
    · cases h
    rename_i right
    split at h
    · rename_i accepted
      split at h
      · cases h
      rename_i known
      split at h
      · rename_i event
        refine ⟨accepted, fun p member => ?_, by simpa [List.any_eq_true] using event⟩
        have r : p.wrong = false := by
          simpa using fun wrong => right (List.any_eq_true.2 ⟨p, member, wrong⟩)
        have k : p.header ≠ .noId := fun noId =>
          known (List.any_eq_true.2 ⟨p, member, by simpa using noId⟩)
        rcases p with ⟨event, header⟩
        cases header <;> simp_all [Post.wrong]
      · cases h
    · cases h
  · rintro ⟨accepted, same, event⟩
    have right : ¬ o.posts.any Post.wrong = true := by
      simp only [List.any_eq_true, not_exists, not_and]
      intro p member
      simp [Post.wrong, same p member]
    have known : ¬ o.posts.any (·.header = .noId) = true := by
      simp only [List.any_eq_true, not_exists, not_and]
      intro p member
      simp [same p member]
    rw [ite_eq_right right, ite_eq_left accepted, ite_eq_right known,
      ite_eq_left (List.any_eq_true.2 event)]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def challenge (header : Header) : Post := ⟨false, header⟩
def event (header : Header) : Post := ⟨true, header⟩

def fixtures : List Fixture := [
  { id := "on-the-challenge-and-the-event",
    observation := ⟨.accepted, [challenge .same, event .same]⟩, expected := .passed },
  { id := "no-challenge", observation := ⟨.accepted, [event .same]⟩,
    expected := .passed },
  { id := "missing-on-both",
    observation := ⟨.accepted, [challenge .missing, event .missing]⟩,
    expected := .failed },
  { id := "missing-on-the-challenge",
    observation := ⟨.accepted, [challenge .missing, event .same]⟩,
    expected := .failed },
  { id := "another-id-on-the-event",
    observation := ⟨.accepted, [challenge .same, event .other]⟩, expected := .failed },
  { id := "missing-on-a-challenge-that-was-refused",
    observation := ⟨.refused callbackEndpointError, [challenge .missing]⟩,
    expected := .failed },
  { id := "subscribe-refused",
    observation := ⟨.refused callbackEndpointError, [challenge .noId]⟩,
    expected := .couldNotRun },
  { id := "no-id-in-the-answer",
    observation := ⟨.accepted, [challenge .noId, event .noId]⟩,
    expected := .couldNotRun },
  { id := "nothing-delivered", observation := ⟨.accepted, [challenge .same]⟩,
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-21.test.ts` replays -/

def Post.json (p : Post) : String :=
  jsonObject 10 [("event", jsonBool p.event), ("header", jsonString p.header.wire)]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("reply", f.observation.reply.json 8),
      ("posts", jsonArray 8 (f.observation.posts.map Post.json))]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-21.json",
    json := tableJson "events-21" [
        eventsSpec "631" "92e45da2cf43fa71d102a8e0de4a33953a232e3311cac3f9177d3aba39507787",
        eventsSpec "531" "ddf0a8ef72feb78876e24e28c5180161cc2f7cf46a40ca9f570d118b2b8f89e8"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events21
