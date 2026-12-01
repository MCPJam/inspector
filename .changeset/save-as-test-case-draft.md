---
"@mcpjam/inspector": patch
---

Behind `eval-recorded-cases` and the steps editor: "Save as test case" proposes the case with `propose_eval_case` and opens it as a draft in the steps editor, beside the recorded chat. Proposed checks show as Proposed with a mark that they passed on the recording and a one-click remove, and are saved unless removed; saved replies and approval rules show under Replies and approvals. The count of proposed checks and the suite picker sit beside Save case. Saving into a new suite creates the suite first and opens the draft there; a suite without one of the chat's servers opens the draft and names the missing server. The case keeps the dialog's name: the session's own title, or its first prompt ending at a sentence or a whole word.
