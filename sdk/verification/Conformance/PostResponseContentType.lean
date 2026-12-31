import Conformance.Verdict
import Conformance.Table

/-!
# `post-response-content-type`

**Source.** Core spec at `8c5d07c80`,
`docs/specification/2025-11-25/basic/transports.mdx`, lines 101–103 (the
same sentence in every revision through 2026-07-28):

> If the input is a JSON-RPC _request_, the server **MUST** either return
> `Content-Type: text/event-stream`, to initiate an SSE stream, or
> `Content-Type: application/json`, to return one JSON object.

**What is proved here.** Media types compare without parameters, without case
and without the spaces or tabs HTTP allows before a parameter (RFC 9110
optional whitespace), and nothing that merely contains an allowed type passes
(`streamish_fails`); the verdicts split every answer as the rule does; and
every fixture's hand-written expectation follows from the rule.

**Reading the check makes** (not settled by the sentence): a non-2xx answer
with no JSON-RPC error came from something in front of the server, so it
says nothing about the rule. A non-2xx answer that carries a JSON-RPC error
is the server's own, and the rule applies to it in full.
-/

namespace Conformance.PostResponseContentType

/-! ## Media types, as lists of characters so the kernel can decide them -/

def lowerChar (c : Char) : Char :=
  if 'A' ≤ c ∧ c ≤ 'Z' then Char.ofNat (c.toNat + 32) else c

def beforeSemicolon : List Char → List Char
  | [] => []
  | ';' :: _ => []
  | c :: rest => c :: beforeSemicolon rest

/-- Optional whitespace: a space or a tab, as RFC 9110 allows around a media
type's parameters. -/
def dropSpaces : List Char → List Char
  | ' ' :: rest => dropSpaces rest
  | '\t' :: rest => dropSpaces rest
  | cs => cs

def trimSpaces (cs : List Char) : List Char :=
  (dropSpaces (dropSpaces cs).reverse).reverse

/-- The bare media type: no parameters, no surrounding spaces or tabs, lower case. -/
def mediaType (contentType : String) : List Char :=
  (trimSpaces (beforeSemicolon contentType.toList)).map lowerChar

/-- The two content types the rule allows. -/
def allowed (contentType : String) : Bool :=
  mediaType contentType == "application/json".toList ||
    mediaType contentType == "text/event-stream".toList

theorem parameters_and_case_ignored :
    allowed "Application/JSON; charset=utf-8" = true := by decide

theorem tab_before_parameters_ignored :
    allowed "application/json\t; charset=utf-8" = true := by decide

theorem streamish_fails : allowed "text/event-streamish" = false := by decide

theorem nested_type_fails : allowed "application/text/event-stream" = false := by decide

/-! ## What can come back, and the verdict -/

inductive Answer where
  /-- An HTTP answer: its status, its `Content-Type` and whether its body is
  a JSON-RPC error. -/
  | http (status : Nat) (contentType : String) (jsonRpcError : Bool)
  /-- The request failed before any answer. -/
  | nothing
  deriving DecidableEq, Repr

/-- The server itself answered: a 2xx, or any status with a JSON-RPC error. -/
def serverAnswered : Answer → Bool
  | .http status _ jsonRpcError => (200 ≤ status && status < 300) || jsonRpcError
  | .nothing => false

/-- The rule holds: the server answered with an allowed content type. -/
def Complies (a : Answer) : Prop :=
  match a with
  | .http _ contentType _ => serverAnswered a = true ∧ allowed contentType = true
  | .nothing => False

/-- The rule is broken: the server answered with any other content type. -/
def Violates (a : Answer) : Prop :=
  match a with
  | .http _ contentType _ => serverAnswered a = true ∧ allowed contentType = false
  | .nothing => False

def grade (a : Answer) : Verdict :=
  match a with
  | .http _ contentType _ =>
    if serverAnswered a then (if allowed contentType then .passed else .failed)
    else .couldNotRun
  | .nothing => .couldNotRun

theorem passed_iff_complies (a : Answer) : grade a = .passed ↔ Complies a := by
  cases a with
  | http status contentType jsonRpcError =>
    by_cases h1 : serverAnswered (.http status contentType jsonRpcError) = true <;>
      by_cases h2 : allowed contentType = true <;> simp_all [grade, Complies]
  | nothing => simp [grade, Complies]

theorem failed_iff_violates (a : Answer) : grade a = .failed ↔ Violates a := by
  cases a with
  | http status contentType jsonRpcError =>
    by_cases h1 : serverAnswered (.http status contentType jsonRpcError) = true <;>
      by_cases h2 : allowed contentType = true <;> simp_all [grade, Violates]
  | nothing => simp [grade, Violates]

theorem gateway_page_gives_no_verdict (contentType : String) :
    grade (.http 401 contentType false) = .couldNotRun := by
  simp [grade, serverAnswered]

/-! ## Fixtures: a fetch stub answers the probe -/

/-- One run against the stub. `status` 0 with no content type means the
request fails before any answer. -/
structure Fixture where
  id : String
  revision : Revision := .v2026_07_28
  status : Nat := 200
  contentType : String
  /-- The body is a JSON-RPC error, not a result. -/
  jsonRpcError : Bool := false
  /-- The request fails before any answer. -/
  unreachable : Bool := false
  expected : Verdict
  deriving Repr

def Fixture.answer (f : Fixture) : Answer :=
  if f.unreachable then .nothing else .http f.status f.contentType f.jsonRpcError

def Fixture.verdict (f : Fixture) : Verdict := grade f.answer

def fixtures : List Fixture := [
  { id := "json", contentType := "application/json", expected := .passed },
  { id := "json-with-charset", contentType := "application/json; charset=utf-8",
    expected := .passed },
  { id := "json-tab-before-parameter", contentType := "application/json\t; charset=utf-8",
    expected := .passed },
  { id := "json-upper-case", contentType := "Application/JSON", expected := .passed },
  { id := "event-stream", contentType := "text/event-stream", expected := .passed },
  { id := "streamish", contentType := "text/event-streamish", expected := .failed },
  { id := "nested-type", contentType := "application/text/event-stream",
    expected := .failed },
  { id := "html", contentType := "text/html", expected := .failed },
  { id := "no-content-type", contentType := "", expected := .failed },
  { id := "error-400-as-html", status := 400, contentType := "text/html",
    jsonRpcError := true, expected := .failed },
  { id := "error-400-as-json", status := 400, contentType := "application/json",
    jsonRpcError := true, expected := .passed },
  { id := "gateway-401-page", status := 401, contentType := "text/html",
    expected := .couldNotRun },
  { id := "gateway-502-page", status := 502, contentType := "text/html",
    expected := .couldNotRun },
  { id := "unreachable", contentType := "", unreachable := true, expected := .couldNotRun },
  { id := "legacy-json", revision := .v2025_11_25, contentType := "application/json",
    expected := .passed },
  { id := "legacy-html", revision := .v2025_11_25, contentType := "text/html",
    expected := .failed }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = f.verdict := by
  decide

/-! ## Export: the table `sdk/tests/verification/post-response-content-type.test.ts` replays -/

def source : SpecSource :=
  coreSpec "docs/specification/2025-11-25/basic/transports.mdx" "101-103"
    "c87bc8d07df72f204c1cb7b37e6a01b8fd1281e1e00995bef776bb57b941615f"

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("protocolVersion", jsonString f.revision.wire),
    ("status", toString f.status),
    ("contentType", jsonString f.contentType),
    ("jsonRpcError", jsonBool f.jsonRpcError),
    ("unreachable", jsonBool f.unreachable),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "post-response-content-type.json",
    json := tableJson "post-response-content-type" [source] [] (fixtures.map Fixture.json) }

end Conformance.PostResponseContentType
