---
"@mcpjam/sdk": patch
---

Completion Complete (`completion-complete`) now asks about an argument the server declared. It used to ask the first prompt about an argument named `value` (or the first template about `id`) without reading what the server listed, so a server whose prompt names its argument differently answered with a correct -32602 and failed. The check now uses the first prompt argument the server lists, or else the first variable of a resource template. When nothing listed takes an argument, the check is not applicable. When the server still answers -32602 (for example because the prompt needs other arguments in `context`), the check reports that it could not run instead of failing the server. A resource-not-found reply for a listed template still fails the check.
