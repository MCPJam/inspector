import Conformance.Verdict
import Conformance.Table

/-!
# The requests of events-6, events-8, events-9 and events-10

These checks send `events/subscribe` or `events/unsubscribe` with one thing
wrong and read how the server refuses it. This module has what they share: the
request MCPJam normally sends, an answer, and how one answer is judged.

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, the error table, line 784:

> `InvalidParams` | `-32602` | The request is statically invalid: […] the
> callback `delivery.url` is malformed or not `https`, or `delivery.secret` is
> not a valid `whsec_` value.

and line 786, `Forbidden` | `-32024`.

A refusal proves something about the one wrong thing only while the normal
request works, so events-6, events-9 and events-10 send that one first.

`sdk/tests/events-conformance/webhook-probe.integration.test.ts` holds the
requests the checks put on the wire against the `probes` of their tables.
-/

namespace Conformance.EventsWebhookProbe

def invalidParams : Int := -32602
def forbidden : Int := -32024
def callbackEndpointError : Int := -32027

/-! ## Probing: a request is the normal one with one thing changed -/

/-- A `delivery.secret`, as far as lines 447 and 633 look at it. -/
structure Secret where
  /-- It starts with `whsec_`. -/
  hasPrefix : Bool
  /-- The rest is base64. -/
  isBase64 : Bool
  /-- How many bytes the base64 stands for. -/
  bytes : Nat
  deriving DecidableEq, Repr

def Secret.valid (s : Secret) : Bool :=
  s.hasPrefix && s.isBase64 && decide (24 ≤ s.bytes) && decide (s.bytes ≤ 64)

inductive Scheme where
  | https
  | http
  deriving DecidableEq, Repr

def Scheme.wire : Scheme → String
  | .https => "https"
  | .http => "http"

structure Request where
  method : String
  /-- The connection carries the user's login. -/
  login : Bool
  /-- The scheme of `delivery.url`. -/
  scheme : Scheme
  /-- `events/unsubscribe` has no secret. -/
  secret : Option Secret
  deriving DecidableEq, Repr

/-- The subscribe request MCPJam normally sends: the receiver's own secret has
32 bytes. -/
def subscribe : Request :=
  { method := "events/subscribe", login := true, scheme := .https,
    secret := some { hasPrefix := true, isBase64 := true, bytes := 32 } }

def unsubscribe : Request :=
  { method := "events/unsubscribe", login := true, scheme := .https, secret := none }

/-! ## Grading -/

/-- An answer to one request. -/
inductive Reply where
  | accepted
  /-- A JSON-RPC error. A code other than the one the rule names was sent
  twice. -/
  | refused (code : Int)
  /-- Nothing the rule can use: no JSON-RPC code, or only a limit
  (`ResourceExhausted`), or two different answers to the same request. -/
  | unclear
  deriving DecidableEq, Repr

/-- The answer to a request the server MUST refuse with `code`. -/
def gradeRefusal (code : Int) : Reply → Verdict
  | .accepted => .failed
  | .refused actual => if actual = code then .passed else .failed
  | .unclear => .couldNotRun

theorem gradeRefusal_failed_iff (code : Int) (r : Reply) :
    gradeRefusal code r = .failed ↔
      r = .accepted ∨ ∃ actual, actual ≠ code ∧ r = .refused actual := by
  cases r <;> simp [gradeRefusal]

/-- A rule that several requests must all keep: one failure decides, and a pass
needs every part. -/
def gradeAll (vs : List Verdict) : Verdict :=
  if .failed ∈ vs then .failed
  else if vs ≠ [] ∧ ∀ v ∈ vs, v = .passed then .passed
  else if vs ≠ [] ∧ .couldNotRun ∉ vs then .notApplicable
  else .couldNotRun

theorem gradeAll_failed_iff (vs : List Verdict) :
    gradeAll vs = .failed ↔ .failed ∈ vs := by
  unfold gradeAll
  by_cases f : Verdict.failed ∈ vs
  · simp [f]
  · rw [ite_eq_right f]
    split
    · simp [f]
    · split <;> simp [f]

theorem gradeAll_passed_iff (vs : List Verdict) :
    gradeAll vs = .passed ↔ vs ≠ [] ∧ ∀ v ∈ vs, v = .passed := by
  unfold gradeAll
  by_cases p : vs ≠ [] ∧ ∀ v ∈ vs, v = .passed
  · have f : Verdict.failed ∉ vs := fun h => by simpa using p.2 _ h
    rw [ite_eq_right f, ite_eq_left p]
    exact ⟨fun _ => p, fun _ => rfl⟩
  · refine ⟨fun h => ?_, fun h => absurd h p⟩
    by_cases f : Verdict.failed ∈ vs
    · rw [ite_eq_left f] at h
      cases h
    · rw [ite_eq_right f, ite_eq_right p] at h
      split at h <;> cases h

/-- The rule does not apply when it does not apply to some part, and no other
part failed or went unanswered. -/
theorem gradeAll_notApplicable_iff (vs : List Verdict) :
    gradeAll vs = .notApplicable ↔
      .failed ∉ vs ∧ .couldNotRun ∉ vs ∧ .notApplicable ∈ vs := by
  unfold gradeAll
  by_cases f : Verdict.failed ∈ vs
  · simp [f]
  rw [ite_eq_right f]
  by_cases p : vs ≠ [] ∧ ∀ v ∈ vs, v = .passed
  · rw [ite_eq_left p]
    exact ⟨fun h => (by cases h), fun h => by simpa using p.2 _ h.2.2⟩
  rw [ite_eq_right p]
  by_cases n : vs ≠ [] ∧ Verdict.couldNotRun ∉ vs
  · rw [ite_eq_left n]
    refine ⟨fun _ => ⟨f, n.2, ?_⟩, fun _ => rfl⟩
    apply Classical.byContradiction
    intro none
    refine p ⟨n.1, fun v h => ?_⟩
    cases v with
    | passed => rfl
    | failed => exact absurd h f
    | couldNotRun => exact absurd h n.2
    | notApplicable => exact absurd h none
  · rw [ite_eq_right n]
    refine ⟨fun h => (by cases h), fun h => absurd ⟨?_, h.2.1⟩ n⟩
    intro empty
    simp [empty] at h

/-- A probe counts only when the normal request was accepted. -/
def withControl (control : Reply) (verdict : Verdict) : Verdict :=
  if control = .accepted then verdict else .couldNotRun

theorem withControl_failed_iff (control : Reply) (verdict : Verdict) :
    withControl control verdict = .failed ↔
      control = .accepted ∧ verdict = .failed := by
  unfold withControl
  by_cases c : control = .accepted <;> simp [c]

/-! ## Export -/

/-- Line 784, which the rules on the secret and the URL name. -/
def invalidParamsSource : SpecSource :=
  eventsSpec "784" "bdf8aadfcf15188e7f3a5976f939f16ccf05af3a83e76fe9808bc27a22cb048b"

/-- Line 786. -/
def forbiddenSource : SpecSource :=
  eventsSpec "786" "02d89231aed9651e406fc4a58af44bb992fbc55c3c4561bd216582fa403061da"

def Reply.json (indent : Nat) : Reply → String
  | .accepted => jsonObject indent [("kind", jsonString "accepted")]
  | .refused code => jsonObject indent [("kind", jsonString "refused"),
      ("code", jsonInt code)]
  | .unclear => jsonObject indent [("kind", jsonString "unclear")]

def Request.json (r : Request) : String :=
  jsonObject 4 [
    ("method", jsonString r.method),
    ("login", jsonBool r.login),
    ("scheme", jsonString r.scheme.wire),
    ("secret", jsonOption (fun s => jsonObject 6 [
      ("hasPrefix", jsonBool s.hasPrefix),
      ("isBase64", jsonBool s.isBase64),
      ("bytes", toString s.bytes)]) r.secret)
  ]

/-- The `strength` field of a table for a SHOULD. A table without it is for a
MUST. The replay test holds it against the check's own. -/
def shouldField : String × String := ("strength", jsonString "SHOULD")

/-- The `probes` field of a table: every request the check sends, in order. -/
def probesField (requests : List Request) : String × String :=
  ("probes", jsonArray 2 (requests.map Request.json))

end Conformance.EventsWebhookProbe
