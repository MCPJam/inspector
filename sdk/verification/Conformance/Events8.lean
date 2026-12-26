import Conformance.EventsWebhookProbe

/-!
# events-8 · a caller with no login is refused with `Forbidden`

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 477:

> `events/subscribe` and `events/unsubscribe` MUST be called with an
> authenticated principal. Servers MUST reject calls without an authorized
> principal with `Forbidden`.

**The check.** It opens a second connection that carries no login and sends
both calls over it. Nothing else in them is wrong. A server that refuses such
a connection before it reads MCP messages (HTTP 401) never sees the calls, so
the check could not run.

**What is proved here.** The probes lack only the login
(`probes_lack_only_the_login`). Accepting either call always fails
(`accepting_fails`), and another code fails only when the calls were valid
apart from the login (`another_code_needs_a_valid_request`).
-/

namespace Conformance.Events8

open EventsWebhookProbe

def probes : List Request :=
  [{ subscribe with login := false }, { unsubscribe with login := false }]

theorem probes_lack_only_the_login :
    probes.map (fun r => { r with login := true }) = [subscribe, unsubscribe] := by
  decide

/-! ## Grading -/

structure Observation where
  /-- The callback URL is `https`, the server offers the event by webhook to
  this caller too, and its arguments are known. -/
  valid : Bool
  subscribe : Reply
  unsubscribe : Reply
  deriving DecidableEq, Repr

def gradeCall (valid : Bool) : Reply → Verdict
  | .refused code =>
    if code = forbidden then .passed else if valid then .failed else .couldNotRun
  | reply => gradeRefusal forbidden reply

def grade (o : Observation) : Verdict :=
  gradeAll [gradeCall o.valid o.subscribe, gradeCall o.valid o.unsubscribe]

theorem gradeCall_valid (r : Reply) : gradeCall true r = gradeRefusal forbidden r := by
  cases r <;> simp [gradeCall, gradeRefusal]

theorem accepting_fails (o : Observation)
    (h : o.subscribe = .accepted ∨ o.unsubscribe = .accepted) : grade o = .failed := by
  rw [grade, gradeAll_failed_iff]
  rcases h with h | h <;> simp [h, gradeCall, gradeRefusal]

theorem another_code_needs_a_valid_request (code : Int) (h : code ≠ forbidden) :
    gradeCall true (.refused code) = .failed ∧
      gradeCall false (.refused code) = .couldNotRun := by
  simp [gradeCall, h]

theorem passed_iff (o : Observation) :
    grade o = .passed ↔
      o.subscribe = .refused forbidden ∧ o.unsubscribe = .refused forbidden := by
  have call (valid : Bool) (r : Reply) :
      gradeCall valid r = .passed ↔ r = .refused forbidden := by
    cases r with
    | refused code =>
      by_cases c : code = forbidden <;> cases valid <;> simp [gradeCall, c]
    | _ => simp [gradeCall, gradeRefusal]
  simp [grade, gradeAll_passed_iff, call]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "both-forbidden",
    observation := ⟨true, .refused forbidden, .refused forbidden⟩, expected := .passed },
  { id := "both-forbidden-and-the-event-is-hidden",
    observation := ⟨false, .refused forbidden, .refused forbidden⟩, expected := .passed },
  { id := "subscribe-accepted",
    observation := ⟨true, .accepted, .accepted⟩, expected := .failed },
  { id := "subscribe-asks-the-callback",
    observation := ⟨true, .refused callbackEndpointError, .refused (-32023)⟩,
    expected := .failed },
  { id := "both-refused-with-another-code",
    observation := ⟨true, .refused (-32600), .refused (-32600)⟩, expected := .failed },
  { id := "unsubscribe-looks-it-up",
    observation := ⟨true, .refused forbidden, .refused (-32023)⟩, expected := .failed },
  { id := "unsubscribe-accepted",
    observation := ⟨true, .refused forbidden, .accepted⟩, expected := .failed },
  { id := "the-event-is-not-offered-without-a-login",
    observation := ⟨false, .refused (-32023), .refused (-32023)⟩, expected := .couldNotRun },
  { id := "accepted-although-not-offered",
    observation := ⟨false, .accepted, .accepted⟩, expected := .failed },
  { id := "a-login-wall-answers",
    observation := ⟨true, .unclear, .unclear⟩, expected := .couldNotRun },
  { id := "one-answer-is-unclear",
    observation := ⟨true, .refused forbidden, .unclear⟩, expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun], ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-8.test.ts` replays -/

def sources : List SpecSource := [
  eventsSpec "477" "b45db9d605c6b84ec61f78e7a7a5dc38ccb5610322cd85200670aeda707f3447",
  forbiddenSource
]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("valid", jsonBool f.observation.valid),
      ("subscribe", f.observation.subscribe.json 8),
      ("unsubscribe", f.observation.unsubscribe.json 8)]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-8.json",
    json := tableJson "events-8" sources [probesField probes]
      (fixtures.map Fixture.json) }

end Conformance.Events8
