import Conformance.EventsDeliveryStatus

/-!
# events-12 · `lastError` is one of the six listed words

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 597:

> `lastError` MUST be a server-generated category string, one of
> `connection_refused`, `timeout`, `tls_error`, `http_4xx`, `http_5xx` or
> `challenge_failed`.

**What is proved here.** Any of the six words passes, also one that does not fit
the `500` the endpoint sent, because the rule only lists the words
(`any_listed_word_passes`). A value that is no string, or any other string,
fails (`failed_iff`).
-/

namespace Conformance.Events12

open EventsDeliveryStatus

/-- The value of `lastError`. The rule never looks into one that is no string. -/
inductive Value where
  | text (s : String)
  | number (n : Int)
  deriving DecidableEq, Repr

def categories : List String :=
  ["connection_refused", "timeout", "tls_error", "http_4xx", "http_5xx", "challenge_failed"]

def gradeValue : Value → Verdict
  | .text s => if s ∈ categories then .passed else .failed
  | .number _ => .failed

def grade : Status Value → Verdict := gradeStatus gradeValue

theorem any_listed_word_passes (s : String) (h : s ∈ categories) :
    grade (.error (.text s)) = .passed := by
  simp [grade, gradeStatus, gradeValue, h]

theorem failed_iff (s : Status Value) :
    grade s = .failed ↔ ∃ v, s = .error v ∧ ∀ word ∈ categories, v ≠ .text word := by
  rw [grade, EventsDeliveryStatus.failed_iff]
  refine exists_congr fun v => and_congr_right fun _ => ?_
  cases v with
  | number n => simp [gradeValue]
  | text t =>
    by_cases h : t ∈ categories
    · simp only [gradeValue, h, ite_true, reduceCtorEq, false_iff]
      exact fun all => all t h rfl
    · simp only [gradeValue, h, ite_false, true_iff]
      rintro word listed ⟨⟩
      exact h listed

/-! ## Fixtures -/

structure Fixture where
  id : String
  status : Status Value
  expected : Verdict
  deriving Repr

def listed : List Fixture :=
  categories.map fun word =>
    { id := word, status := .error (.text word), expected := .passed }

def fixtures : List Fixture := listed ++ [
  { id := "another-word", status := .error (.text "server_error"), expected := .failed },
  { id := "a-listed-word-in-capitals", status := .error (.text "HTTP_5XX"),
    expected := .failed },
  { id := "a-listed-word-with-more-text", status := .error (.text "http_5xx: 500"),
    expected := .failed },
  { id := "empty", status := .error (.text ""), expected := .failed },
  { id := "a-number", status := .error (.number 500), expected := .failed },
  { id := "no-delivery-status", status := .noStatus, expected := .notApplicable },
  { id := "no-last-error", status := .noError, expected := .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = grade f.status := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-12.test.ts` replays -/

def Value.json : Value → String
  | .text s => jsonString s
  | .number n => jsonInt n

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", f.status.json (fun v => ("lastError", v.json)) 6),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-12.json",
    json := tableJson "events-12" [
        eventsSpec "597" "b7d64ea82688c323c4e2948fc67dc8c4ab6113de085c17b6c973870f798b9569"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events12
