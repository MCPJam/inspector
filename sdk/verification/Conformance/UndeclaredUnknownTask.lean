import Conformance.Verdict
import Conformance.Table

/-!
# `tasks-undeclared-unknown-task-rejected`: ruling CQT-185-B

**Sources.** The Tasks extension at `09781e83a`,
`specification/2026-07-28/tasks.md`:

lines 793–795
> - Invalid or nonexistent `taskId`: `-32602` (Invalid params)
>   - Servers **MUST** return this error for `tasks/get`.
>   - Servers **SHOULD** return this error for `tasks/update` and `tasks/cancel`.

lines 797–799
> - Missing required client capabilities: `-32021` (Missing Required Client Capability)
>   - Servers **MUST** return this error for non-declaring clients requesting task
>     notifications on `subscriptions/listen`.
>   - Servers **MUST** return this error for non-declaring clients issuing `tasks/get`,
>     `tasks/update`, and `tasks/cancel` requests.

and the core spec at `8c5d07c80`, `docs/specification/2026-07-28/basic/index.mdx`,
lines 388–393
> A server **MUST NOT** rely on capabilities the client has not declared. If
> processing a request requires a capability the client did not include in
> `io.modelcontextprotocol/clientCapabilities`, the server **MUST** return a
> `MissingRequiredClientCapabilityError` (`-32021`) whose `data.requiredCapabilities`
> lists the missing capabilities. On HTTP, the response status **MUST** be `400 Bad Request`.

**The question.** A client that did not declare the extension sends `tasks/get`,
`tasks/update` or `tasks/cancel` for a task the server does not have, for example
one it has purged (`tasks.md` line 830 allows that). Both sentences apply, neither
mentions the other, and the spec does not say which error wins.

**Ruling CQT-185-B (Marcelo, 18 Dec): `tasks/get` may answer either code;
`tasks/update` and `tasks/cancel` need `-32021`.** For `tasks/get` both are MUSTs
with no order, the same shape as PVH-A1, so `-32021` on HTTP 400 or `-32602`
passes (`Reading.eitherOnGet`). For `tasks/update` and `tasks/cancel` the text
ranks them itself: `-32602` is only a SHOULD and `-32021` is a MUST, so only
`-32021` on HTTP 400 passes. Before the ruling the Tasks suite graded every method
by the second reading (`Reading.capabilityFirst`); `contested_iff_readings_differ`
names the answers the two grade differently.

**Scope.** The check sends the three methods without the declaration, for a task id
the server never issued. A live task id and `subscriptions/listen` belong to
`tasks-undeclared-capability-rejected`, which this ruling leaves alone. This model
covers JSON-RPC answers only: a reply with no JSON-RPC error, or none at all, is
graded as that check grades it.
-/

namespace Conformance.UndeclaredUnknownTask

def missingCapability : Int := -32021
def invalidParams : Int := -32602

inductive Method where
  | get
  | update
  | cancel
  deriving DecidableEq, Repr

def Method.wire : Method → String
  | .get => "tasks/get"
  | .update => "tasks/update"
  | .cancel => "tasks/cancel"

inductive Reading where
  /-- `-32021` on HTTP 400 for all three methods. -/
  | capabilityFirst
  /-- `-32021` on HTTP 400, and for `tasks/get` also `-32602`. -/
  | eitherOnGet
  deriving DecidableEq, Repr

/-- The reading the SDK grades by: Marcelo's ruling on CQT-185-B, 18 Dec. -/
def current : Reading := .eitherOnGet

def Reading.wire : Reading → String
  | .capabilityFirst => "capability-first"
  | .eitherOnGet => "either-on-get"

inductive Answer where
  /-- The server refused with a JSON-RPC error, on this HTTP status. -/
  | serverError (status : Nat) (code : Int)
  /-- The server served the request. -/
  | served
  deriving DecidableEq, Repr

/-- The code, besides `-32021`, that `r` lets `m` be refused with. -/
def Reading.alsoAccepts : Reading → Method → Int → Bool
  | .eitherOnGet, .get, code => code == invalidParams
  | _, _, _ => false

def grade (r : Reading) (m : Method) : Answer → Verdict
  | .serverError status code =>
      if code == missingCapability then
        if status == 400 then .passed else .failed
      else if r.alsoAccepts m code then .passed
      else .failed
  | .served => .failed

/-- `-32021` needs HTTP 400 under either reading, on every method. -/
theorem missing_capability_needs_400 (r : Reading) (m : Method) (status : Nat)
    (h : status ≠ 400) :
    grade r m (.serverError status missingCapability) = .failed := by
  simp [grade, missingCapability, h]

/-- `-32602` on `tasks/update` and `tasks/cancel` fails under either reading. -/
theorem invalid_params_fails_on_mutations (r : Reading) (m : Method) (h : m ≠ .get)
    (status : Nat) :
    grade r m (.serverError status invalidParams) = .failed := by
  cases r <;> cases m <;> simp_all [grade, Reading.alsoAccepts, invalidParams, missingCapability]

/-- Under the ruling, `-32602` on `tasks/get` passes at any status. -/
theorem get_accepts_invalid_params (status : Nat) :
    grade .eitherOnGet .get (.serverError status invalidParams) = .passed := by
  simp [grade, Reading.alsoAccepts, invalidParams, missingCapability]

/-- The readings differ only on `tasks/get` answered with `-32602`. -/
theorem readings_differ_only_on_get_invalid_params (m : Method) (a : Answer) :
    grade .capabilityFirst m a ≠ grade .eitherOnGet m a ↔
      m = .get ∧ ∃ status, a = .serverError status invalidParams := by
  cases a with
  | served => simp [grade]
  | serverError status code =>
    by_cases h21 : code = missingCapability
    · subst h21
      cases m <;> simp [grade, invalidParams, missingCapability]
    · by_cases h02 : code = invalidParams
      · subst h02
        cases m <;> simp [grade, Reading.alsoAccepts, invalidParams, missingCapability]
      · cases m <;> simp [grade, Reading.alsoAccepts, h21, h02]

/-! ## Fixtures: one non-conforming answer to one of the three methods -/

structure Fixture where
  id : String
  /-- The method that gets `answer`; the other two are refused as required. -/
  method : Method
  answer : Answer
  /-- The verdict under the current reading, written down by hand. -/
  expected : Verdict
  /-- Written down by hand: the two readings CQT-185-B chose between grade it differently. -/
  contested : Bool := false
  deriving Repr

def Fixture.verdictUnder (f : Fixture) (r : Reading) : Verdict := grade r f.method f.answer

def fixtures : List Fixture := [
  { id := "get-32021-on-400", method := .get, answer := .serverError 400 missingCapability,
    expected := .passed },
  { id := "get-32021-on-200", method := .get, answer := .serverError 200 missingCapability,
    expected := .failed },
  { id := "get-32602", method := .get, answer := .serverError 200 invalidParams,
    expected := .passed, contested := true },
  { id := "get-32602-on-400", method := .get, answer := .serverError 400 invalidParams,
    expected := .passed, contested := true },
  { id := "get-32601", method := .get, answer := .serverError 200 (-32601),
    expected := .failed },
  { id := "get-served", method := .get, answer := .served, expected := .failed },
  { id := "update-32021-on-400", method := .update, answer := .serverError 400 missingCapability,
    expected := .passed },
  { id := "update-32021-on-200", method := .update, answer := .serverError 200 missingCapability,
    expected := .failed },
  { id := "update-32602", method := .update, answer := .serverError 200 invalidParams,
    expected := .failed },
  { id := "update-served", method := .update, answer := .served, expected := .failed },
  { id := "cancel-32021-on-400", method := .cancel, answer := .serverError 400 missingCapability,
    expected := .passed },
  { id := "cancel-32602", method := .cancel, answer := .serverError 200 invalidParams,
    expected := .failed },
  { id := "cancel-served", method := .cancel, answer := .served, expected := .failed }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = f.verdictUnder current := by
  decide

/-- The hand-written `contested` marks are exactly the fixtures a ruling changes. -/
theorem contested_iff_readings_differ :
    ∀ f ∈ fixtures,
      f.contested = (f.verdictUnder .capabilityFirst != f.verdictUnder .eitherOnGet) := by
  decide

/-! ## Export: the table `sdk/tests/verification/undeclared-unknown-task.test.ts` replays -/

def sources : List SpecSource := [
  { repo := "modelcontextprotocol/ext-tasks",
    commit := "09781e83a0ff0367b7df591ceb21ad9562d0e229",
    path := "specification/2026-07-28/tasks.md", lines := "793-795",
    excerptSha256 := "b4e1e1d60e2d937a2d38fe506b6bf6ac815e0b3efbdaf24de3f2144b0ddd0075" },
  { repo := "modelcontextprotocol/ext-tasks",
    commit := "09781e83a0ff0367b7df591ceb21ad9562d0e229",
    path := "specification/2026-07-28/tasks.md", lines := "797-799",
    excerptSha256 := "5e3d4fc87722b717fd766281ba701b034c36540fa037f281bd475cd11716a8a7" },
  coreSpec "docs/specification/2026-07-28/basic/index.mdx" "388-393"
    "b1396bb70a8d8fbe7fc095502619a0d1243e9a50f03d769fd8af46c7c285b904"
]

def Answer.json : Answer → String
  | .serverError status code => jsonObject 6 [("kind", jsonString "serverError"),
      ("status", toString status), ("code", jsonInt code)]
  | .served => jsonObject 6 [("kind", jsonString "served")]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("method", jsonString f.method.wire),
    ("answer", f.answer.json),
    ("expected", jsonString f.expected.wire),
    ("contested", jsonBool f.contested),
    ("ifCapabilityFirst", jsonString (f.verdictUnder .capabilityFirst).wire)
  ]

def table : RuleTable :=
  { file := "undeclared-unknown-task.json",
    json := tableJson "tasks-undeclared-unknown-task-rejected" sources
      [("ruling", jsonObject 2 [
        ("id", jsonString "CQT-185-B"),
        ("decidedOn", jsonString "2026-12-18"),
        ("reading", jsonString current.wire),
        ("alternative", jsonString Reading.capabilityFirst.wire)
      ])]
      (fixtures.map Fixture.json) }

end Conformance.UndeclaredUnknownTask
