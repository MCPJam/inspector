import Conformance.Verdict
import Conformance.Table
import Conformance.S237
import Conformance.PostResponseContentType
import Conformance.HeaderMismatch

namespace Conformance

/-- Every exported fixture table, one per modeled rule. -/
def allTables : List RuleTable :=
  [S237.table, PostResponseContentType.table, HeaderMismatch.table]

end Conformance
