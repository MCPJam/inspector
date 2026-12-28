import Conformance.Verdict
import Conformance.Table

/-!
# S237 · `modern-missing-protocol-version-rejected`

**Source.** `modelcontextprotocol/modelcontextprotocol` at
`8c5d07c80753556fa05e3f0445da224241a0c094`, as the backend's `npm run specs`
unpacks it (`specs` branch `0c325db19c30d0243486933967dc9500e04c7d73`):
`docs/specification/2026-07-28/basic/index.mdx`, "Per-request protocol
fields", lines 381–383, excerpt sha256
`779ef97bfc6abe339d7aa0a28ed20ad68c19682a59dc8feaaa87e79a8f5040dc`. The
excerpt is the same at `583690ba1`, the commit the MACR-65 docs cite.

> A request missing any required field is malformed; the server **MUST**
> reject it with JSON-RPC error code `-32602` (Invalid params). On HTTP, the
> response status **MUST** be `400 Bad Request`.

The table above it marks `io.modelcontextprotocol/protocolVersion` required.
S237 grades the error code only; S232 (`modern-missing-envelope-status-400`)
grades the HTTP status.

**What is proved here.** The verdicts split every possible answer exactly as
the rule does (`passed_iff_complies`, `failed_iff_violates`,
`couldNotRun_iff_unobserved`); the HTTP status never changes the verdict
(`status_not_graded`); the probe lacks only the protocol version
(`probe_lacks_only_version`); every fixture's hand-written expectation follows
from the rule (`expectations_follow_from_rule`); and the fixtures reach every
kind of answer and every verdict. Lean checks these statements against this
model. It cannot check that the model reads the prose correctly: a person
does that, against the excerpt above.
-/

namespace Conformance.S237

/-! ## The probe -/

/-- The parts of a 2026-07-28 request that the rule is about. -/
structure Probe where
  method : String
  /-- The `MCP-Protocol-Version` header. -/
  headerVersion : Option String
  /-- `io.modelcontextprotocol/protocolVersion` in `_meta`. -/
  bodyVersion : Option String
  /-- Whether `io.modelcontextprotocol/clientCapabilities` is in `_meta`. -/
  bodyCapabilities : Bool
  deriving DecidableEq, Repr

/-- The normal client's request with only the body's protocol version left out. -/
def probe (method : String) : Probe :=
  { method, headerVersion := some "2026-07-28", bodyVersion := none,
    bodyCapabilities := true }

/-- The rule's premise: a request missing a required field is malformed. -/
def Probe.malformed (p : Probe) : Bool :=
  p.bodyVersion.isNone || !p.bodyCapabilities

theorem probe_lacks_only_version (method : String) :
    (probe method).headerVersion = some "2026-07-28" ∧
      (probe method).bodyVersion = none ∧
      (probe method).bodyCapabilities = true :=
  ⟨rfl, rfl, rfl⟩

theorem probe_is_malformed (method : String) : (probe method).malformed = true := rfl

/-! ## What can come back, and what the rule says about it -/

def invalidParams : Int := -32602
def methodNotFound : Int := -32601

/-- What reached MCPJam in answer to the probe. -/
inductive Answer where
  /-- The server refused with a JSON-RPC error. -/
  | serverError (status : Nat) (code : Int)
  /-- The server served the request with a JSON-RPC result. -/
  | served (status : Nat)
  /-- The server answered with neither a JSON-RPC error nor a result. -/
  | noJsonRpc (status : Nat)
  /-- Headers arrived but the body could not be read, so its code is unknown. -/
  | unreadable (status : Nat)
  /-- A login wall or a gateway answered instead of the server. -/
  | inFront (status : Nat)
  /-- Nothing came back in time, or the server could not be reached. -/
  | nothing
  deriving DecidableEq, Repr

/-- The rule holds: the server rejected the request with `-32602`. -/
def Complies : Answer → Prop
  | .serverError _ code => code = invalidParams
  | .served _ => False
  | .noJsonRpc _ => False
  | .unreadable _ => False
  | .inFront _ => False
  | .nothing => False

/-- The rule is broken: the server itself answered, and not with `-32602`. -/
def Violates : Answer → Prop
  | .serverError _ code => code ≠ invalidParams
  | .served _ => True
  | .noJsonRpc _ => True
  | .unreadable _ => False
  | .inFront _ => False
  | .nothing => False

/-- The answer shows nothing about how the server treats the request. -/
def Unobserved : Answer → Prop
  | .serverError _ _ => False
  | .served _ => False
  | .noJsonRpc _ => False
  | .unreadable _ => True
  | .inFront _ => True
  | .nothing => True

/-! ## The verdict -/

/-- MCPJam's verdict for the answer it grades. -/
def grade : Answer → Verdict
  | .serverError _ code => if code = invalidParams then .passed else .failed
  | .served _ => .failed
  | .noJsonRpc _ => .failed
  | .unreadable _ => .couldNotRun
  | .inFront _ => .couldNotRun
  | .nothing => .couldNotRun

theorem passed_iff_complies (a : Answer) : grade a = .passed ↔ Complies a := by
  cases a with
  | serverError status code =>
    by_cases h : code = invalidParams <;> simp [grade, Complies, h]
  | _ => simp [grade, Complies]

theorem failed_iff_violates (a : Answer) : grade a = .failed ↔ Violates a := by
  cases a with
  | serverError status code =>
    by_cases h : code = invalidParams <;> simp [grade, Violates, h]
  | _ => simp [grade, Violates]

theorem couldNotRun_iff_unobserved (a : Answer) :
    grade a = .couldNotRun ↔ Unobserved a := by
  cases a with
  | serverError status code =>
    by_cases h : code = invalidParams <;> simp [grade, Unobserved, h]
  | _ => simp [grade, Unobserved]

/-- The status is S232's rule: a `-32602` over HTTP 200 still passes S237. -/
theorem status_not_graded (status₁ status₂ : Nat) (code : Int) :
    grade (.serverError status₁ code) = grade (.serverError status₂ code) := rfl

theorem invalid_params_passes (status : Nat) :
    grade (.serverError status invalidParams) = .passed := by
  simp [grade]

theorem invalid_request_fails (status : Nat) :
    grade (.serverError status (-32600)) = .failed := by
  simp [grade, invalidParams]

theorem no_answer_gives_no_verdict : grade .nothing = .couldNotRun := rfl

/-! ## Which answer is graded -/

/-- Whether the probe asks again with `server/discover`. A server with no
`tools/list` can answer `-32601` before it reads `_meta`; every 2026-07-28
server serves `server/discover`.

Ruling S237-A1 (Marcelo, 18 Dec): keep. The spec does not say whether a
server must check `_meta` before it checks the method, so a `-32601` here is
neither a pass nor a fail, and the probe asks again with `server/discover`. -/
def fallsBack : Answer → Bool
  | .serverError _ code => code == methodNotFound
  | _ => false

def gradedAnswer (toolsList discover : Answer) : Answer :=
  if fallsBack toolsList then discover else toolsList

/-- S237 is a 2026-07-28 rule; earlier revisions carry no per-request `_meta`. -/
def applies : Revision → Bool
  | .v2026_07_28 => true
  | _ => false

/-! ## Fixtures: the fake server in `tests/mcp-conformance/missing-meta-fake-server.ts` -/

/-- How the fake server answers the probe (its `MissingAnswer`). -/
inductive FakeAnswer where
  | reject
  | status200
  | code32600
  | code32020
  | serve
  | bare400
  | gateway502
  | hang
  | unreachable
  | cutOff
  deriving DecidableEq, Repr

def FakeAnswer.wire : FakeAnswer → String
  | .reject => "reject"
  | .status200 => "status200"
  | .code32600 => "code32600"
  | .code32020 => "code32020"
  | .serve => "serve"
  | .bare400 => "bare400"
  | .gateway502 => "gateway502"
  | .hang => "hang"
  | .unreachable => "unreachable"
  | .cutOff => "cutOff"

/-- That answer in the rule's terms. -/
def FakeAnswer.answer : FakeAnswer → Answer
  | .reject => .serverError 400 invalidParams
  | .status200 => .serverError 200 invalidParams
  | .code32600 => .serverError 400 (-32600)
  | .code32020 => .serverError 400 (-32020)
  | .serve => .served 200
  | .bare400 => .noJsonRpc 400
  | .gateway502 => .inFront 502
  | .hang => .nothing
  | .unreachable => .nothing
  | .cutOff => .unreadable 400

/-- One run of the check against the fake server. Each fixture changes one
fact from `rejects-with-32602`, except the `server/discover` pair, which
changes one fact from a server with no tools. -/
structure Fixture where
  id : String
  missing : FakeAnswer
  /-- Every request gets HTTP 401 (`status: 401`): a login wall. -/
  loginWall : Bool := false
  /-- `tools/list` answers `-32601` before `_meta` is read (`noTools`). -/
  noTools : Bool := false
  revision : Revision := .v2026_07_28
  /-- The verdict the rule calls for, written down by hand. -/
  expected : Verdict
  deriving Repr

def Fixture.toolsListAnswer (f : Fixture) : Answer :=
  if f.loginWall then .inFront 401
  else if f.noTools then .serverError 404 methodNotFound
  else f.missing.answer

def Fixture.discoverAnswer (f : Fixture) : Answer :=
  if f.loginWall then .inFront 401 else f.missing.answer

def Fixture.graded (f : Fixture) : Answer :=
  gradedAnswer f.toolsListAnswer f.discoverAnswer

def Fixture.probedMethod (f : Fixture) : String :=
  if fallsBack f.toolsListAnswer then "server/discover" else "tools/list"

/-- How many probe requests the check sends. -/
def Fixture.probes (f : Fixture) : Nat :=
  if applies f.revision then (if fallsBack f.toolsListAnswer then 2 else 1) else 0

/-- The verdict the rule gives this run. -/
def Fixture.verdict (f : Fixture) : Verdict :=
  if applies f.revision then grade f.graded else .notApplicable

def fixtures : List Fixture := [
  { id := "rejects-with-32602", missing := .reject, expected := .passed },
  { id := "rejects-with-32602-over-http-200", missing := .status200, expected := .passed },
  { id := "serves-the-request", missing := .serve, expected := .failed },
  { id := "rejects-with-32600", missing := .code32600, expected := .failed },
  { id := "rejects-with-header-error-32020", missing := .code32020, expected := .failed },
  { id := "refuses-with-bare-400", missing := .bare400, expected := .failed },
  { id := "login-wall-401", missing := .reject, loginWall := true, expected := .couldNotRun },
  { id := "gateway-502-in-front", missing := .gateway502, expected := .couldNotRun },
  { id := "body-cut-off", missing := .cutOff, expected := .couldNotRun },
  { id := "no-answer-in-time", missing := .hang, expected := .couldNotRun },
  { id := "unreachable", missing := .unreachable, expected := .couldNotRun },
  { id := "no-tools-discover-rejects-with-32602", missing := .reject, noTools := true,
    expected := .passed },
  { id := "no-tools-discover-served", missing := .serve, noTools := true, expected := .failed },
  { id := "revision-2025-03-26", missing := .reject, revision := .v2025_03_26,
    expected := .notApplicable },
  { id := "revision-2025-06-18", missing := .reject, revision := .v2025_06_18,
    expected := .notApplicable },
  { id := "revision-2025-11-25", missing := .reject, revision := .v2025_11_25,
    expected := .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = f.verdict := by
  decide

/-! ## The fixtures exercise every branch -/

inductive AnswerKind where
  | serverError
  | served
  | noJsonRpc
  | unreadable
  | inFront
  | nothing
  deriving DecidableEq, Repr

def Answer.kind : Answer → AnswerKind
  | .serverError _ _ => .serverError
  | .served _ => .served
  | .noJsonRpc _ => .noJsonRpc
  | .unreadable _ => .unreadable
  | .inFront _ => .inFront
  | .nothing => .nothing

def allKinds : List AnswerKind :=
  [.serverError, .served, .noJsonRpc, .unreadable, .inFront, .nothing]

theorem allKinds_complete (k : AnswerKind) : k ∈ allKinds := by
  cases k <;> decide

theorem every_answer_kind_exercised :
    ∀ k ∈ allKinds, ∃ f ∈ fixtures, applies f.revision = true ∧ f.graded.kind = k := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun, .notApplicable],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## What the SDK reports about the graded answer -/

def Answer.status? : Answer → Option Nat
  | .serverError status _ => some status
  | .served status => some status
  | .noJsonRpc status => some status
  | .unreadable status => some status
  | .inFront status => some status
  | .nothing => none

def Answer.code? : Answer → Option Int
  | .serverError _ code => some code
  | _ => none

/-! ## Export: the table the SDK replays (`sdk/tests/verification/s237.test.ts`) -/

def source : SpecSource :=
  coreSpec "docs/specification/2026-07-28/basic/index.mdx" "381-383"
    "779ef97bfc6abe339d7aa0a28ed20ad68c19682a59dc8feaaa87e79a8f5040dc"

def Fixture.json (f : Fixture) : String :=
  let applicable := applies f.revision
  let graded := f.graded
  jsonObject 4 [
    ("id", jsonString f.id),
    ("server", jsonObject 6 [
      ("missing", jsonString f.missing.wire),
      ("loginWall", jsonBool f.loginWall),
      ("noTools", jsonBool f.noTools),
      ("protocolVersion", jsonString f.revision.wire)
    ]),
    ("expected", jsonString f.expected.wire),
    ("probes", toString f.probes),
    ("probedMethod", if applicable then jsonString f.probedMethod else "null"),
    ("httpStatus", if applicable then jsonOption toString graded.status? else "null"),
    ("jsonRpcCode", if applicable then jsonOption jsonInt graded.code? else "null")
  ]

def table : RuleTable :=
  let shape := probe "tools/list"
  { file := "s237.json",
    json := tableJson "modern-missing-protocol-version-rejected" [source]
      [("probe", jsonObject 2 [
        ("method", jsonString shape.method),
        ("headerVersion", jsonOption jsonString shape.headerVersion),
        ("bodyVersion", jsonOption jsonString shape.bodyVersion),
        ("bodyCapabilities", jsonBool shape.bodyCapabilities)
      ])]
      (fixtures.map Fixture.json) }

end Conformance.S237
