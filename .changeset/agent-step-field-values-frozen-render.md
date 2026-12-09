---
"@mcpjam/inspector": patch
---

An agent step no longer reads the value of a field that has a placeholder. The app's snapshot printed that value on its own line, below the field, and the step passed it to the model. A frozen run of a case made only of tool call steps checks that its view rendered, as a live run does, and no longer passes without one.
