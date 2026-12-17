import Conformance.Verdict
import Conformance.Table
import Conformance.S237
import Conformance.PostResponseContentType

namespace Conformance

/-- Every exported fixture table, one per modeled rule. -/
def allTables : List RuleTable :=
  [S237.table, PostResponseContentType.table]

end Conformance
