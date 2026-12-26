import Conformance.EventsWebhookProbe

/-!
# events-6 · a malformed `delivery.secret` is refused

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 633:

> Servers MUST reject a `delivery.secret` that is not `whsec_` followed by
> base64 that decodes to 24 to 64 bytes.

Line 447 says the same and names the code: "Servers MUST reject other values
with `InvalidParams`."

**The check.** After a normal subscribe it sends six more to the same callback
URL, each with another secret: four bad ones and the two valid ones at the ends
of the range.

**What is proved here.** Each bad secret breaks one thing
(`bad_secrets_break_one_thing`), the lengths sit right at the limits
(`lengths_are_at_the_limits`), and only the answer to a bad secret can fail the
server (`only_a_bad_secret_fails`).
-/

namespace Conformance.Events6

open EventsWebhookProbe

inductive Kind where
  | noPrefix
  | notBase64
  | bytes23
  | bytes65
  | bytes24
  | bytes64
  deriving DecidableEq, Repr

def Kind.wire : Kind → String
  | .noPrefix => "no-prefix"
  | .notBase64 => "not-base64"
  | .bytes23 => "23-bytes"
  | .bytes65 => "65-bytes"
  | .bytes24 => "24-bytes"
  | .bytes64 => "64-bytes"

def kinds : List Kind := [.noPrefix, .notBase64, .bytes23, .bytes65, .bytes24, .bytes64]

def Kind.secret : Kind → Secret
  | .noPrefix => { hasPrefix := false, isBase64 := true, bytes := 32 }
  | .notBase64 => { hasPrefix := true, isBase64 := false, bytes := 32 }
  | .bytes23 => { hasPrefix := true, isBase64 := true, bytes := 23 }
  | .bytes65 => { hasPrefix := true, isBase64 := true, bytes := 65 }
  | .bytes24 => { hasPrefix := true, isBase64 := true, bytes := 24 }
  | .bytes64 => { hasPrefix := true, isBase64 := true, bytes := 64 }

/-- The normal request with another secret, and nothing else changed. -/
def request (kind : Kind) : Request := { subscribe with secret := some kind.secret }

theorem valid_kinds (kind : Kind) :
    kind.secret.valid = true ↔ kind = .bytes24 ∨ kind = .bytes64 := by
  cases kind <;> decide

/-- Repair the one thing and the secret is valid. -/
theorem bad_secrets_break_one_thing :
    ({ Kind.noPrefix.secret with hasPrefix := true } : Secret).valid = true ∧
      ({ Kind.notBase64.secret with isBase64 := true } : Secret).valid = true ∧
      ({ Kind.bytes23.secret with bytes := 24 } : Secret).valid = true ∧
      ({ Kind.bytes65.secret with bytes := 64 } : Secret).valid = true := by
  decide

theorem lengths_are_at_the_limits :
    Kind.bytes23.secret.bytes + 1 = Kind.bytes24.secret.bytes ∧
      Kind.bytes64.secret.bytes + 1 = Kind.bytes65.secret.bytes := by
  decide

/-! ## Grading -/

structure Probe where
  kind : Kind
  reply : Reply
  deriving DecidableEq, Repr

/-- The answer to a valid secret. The receiver does not know the secrets the
check makes up, so a server that asks the callback again ends in
`CallbackEndpointError`. It took the secret, which is all this needs. -/
def gradeValid (r : Reply) : Verdict :=
  if r = .accepted ∨ r = .refused callbackEndpointError then .passed else .couldNotRun

def gradeProbe (p : Probe) : Verdict :=
  if p.kind.secret.valid then gradeValid p.reply else gradeRefusal invalidParams p.reply

structure Observation where
  /-- The answer to the normal request. -/
  control : Reply
  probes : List Probe
  deriving DecidableEq, Repr

def grade (o : Observation) : Verdict :=
  withControl o.control (gradeAll (o.probes.map gradeProbe))

theorem only_a_bad_secret_fails (o : Observation) (failed : grade o = .failed) :
    ∃ p ∈ o.probes, p.kind.secret.valid = false ∧
      gradeRefusal invalidParams p.reply = .failed := by
  rw [grade, withControl_failed_iff, gradeAll_failed_iff, List.mem_map] at failed
  obtain ⟨_, p, member, verdict⟩ := failed
  refine ⟨p, member, ?_⟩
  unfold gradeProbe gradeValid at verdict
  by_cases valid : p.kind.secret.valid = true
  · rw [ite_eq_left valid] at verdict
    split at verdict <;> cases verdict
  · rw [ite_eq_right valid] at verdict
    exact ⟨by simpa using valid, verdict⟩

theorem no_working_subscribe_is_never_judged (o : Observation)
    (h : o.control ≠ .accepted) : grade o = .couldNotRun := by
  simp [grade, withControl, h]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

/-- Every secret answered as a conformant server does, except the ones named. -/
def answers (except : List Probe) : List Probe :=
  kinds.map fun kind =>
    match except.find? (·.kind = kind) with
    | some probe => probe
    | none => ⟨kind, if kind.secret.valid then .accepted else .refused invalidParams⟩

def fixtures : List Fixture := [
  { id := "refuses-each-bad-secret", observation := ⟨.accepted, answers []⟩,
    expected := .passed },
  { id := "accepts-no-prefix", observation := ⟨.accepted, answers [⟨.noPrefix, .accepted⟩]⟩,
    expected := .failed },
  { id := "accepts-what-is-not-base64",
    observation := ⟨.accepted, answers [⟨.notBase64, .accepted⟩]⟩, expected := .failed },
  { id := "accepts-23-bytes", observation := ⟨.accepted, answers [⟨.bytes23, .accepted⟩]⟩,
    expected := .failed },
  { id := "accepts-65-bytes", observation := ⟨.accepted, answers [⟨.bytes65, .accepted⟩]⟩,
    expected := .failed },
  { id := "refuses-with-another-code",
    observation := ⟨.accepted, answers [⟨.noPrefix, .refused (-32600)⟩,
      ⟨.notBase64, .refused (-32600)⟩, ⟨.bytes23, .refused (-32600)⟩,
      ⟨.bytes65, .refused (-32600)⟩]⟩,
    expected := .failed },
  { id := "asks-the-callback-about-a-bad-secret",
    observation := ⟨.accepted, answers [⟨.bytes23, .refused callbackEndpointError⟩]⟩,
    expected := .failed },
  { id := "asks-the-callback-about-valid-secrets",
    observation := ⟨.accepted, answers [⟨.bytes24, .refused callbackEndpointError⟩,
      ⟨.bytes64, .refused callbackEndpointError⟩]⟩,
    expected := .passed },
  { id := "refuses-a-valid-secret-too",
    observation := ⟨.accepted, answers [⟨.bytes64, .refused invalidParams⟩]⟩,
    expected := .couldNotRun },
  { id := "one-answer-is-unclear",
    observation := ⟨.accepted, answers [⟨.bytes65, .unclear⟩]⟩, expected := .couldNotRun },
  { id := "unclear-does-not-hide-a-failure",
    observation := ⟨.accepted, answers [⟨.noPrefix, .accepted⟩, ⟨.bytes65, .unclear⟩]⟩,
    expected := .failed },
  { id := "refuses-the-normal-request", observation := ⟨.refused forbidden, []⟩,
    expected := .couldNotRun },
  { id := "no-answer-to-the-normal-request", observation := ⟨.unclear, []⟩,
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun], ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-6.test.ts` replays -/

def sources : List SpecSource := [
  eventsSpec "633" "0876a59cca20728b04d49261cfef40add7a516540736366b0df6db8cfef4145d",
  eventsSpec "447" "2526cc1232da3abc3e6fc9a6697b620c020f181d6b7dc0c9f0314cdecc899652",
  invalidParamsSource
]

def Probe.json (p : Probe) : String :=
  jsonObject 8 [("secret", jsonString p.kind.wire), ("reply", p.reply.json 10)]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("control", f.observation.control.json 8),
      ("probes", jsonArray 8 (f.observation.probes.map Probe.json))]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-6.json",
    json := tableJson "events-6" sources [probesField (subscribe :: kinds.map request)]
      (fixtures.map Fixture.json) }

end Conformance.Events6
