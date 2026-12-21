---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": patch
---

`mcpjam test` runs a suite file on the project's client, as a hosted run of the file does: the client the file names in `target.hosts`, else the project's default client as saved in the app, edits included. The report and the summary line name the client. A client the file names that the project doesn't have, or one with a custom agent loop, stops the run before it starts. What a local run can't give a client (its computer, browser or saved skills) is left out with a warning, and when the server can't say which client is the default the run uses the default client's starting settings and says so.

The API's client list marks the project's default client (`isDefault`).
