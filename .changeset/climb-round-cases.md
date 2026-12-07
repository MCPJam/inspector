---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

A settled climb round lists the cases whose numbers changed (`cases` in `get_climb` and `cloud climbs get`): each case's passed iterations in the run the round was compared with and in its own run, and whether it got better or worse as a rate. The climb page shows them as Cases that changed, worse first, marks the aimed finding's cases, and marks a case that also moved in the baseline round, where nothing changed, since it may have moved by chance. The baseline round's cases are the noise between the real server and the unchanged mock.
