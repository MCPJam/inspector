---
"@mcpjam/sdk": patch
---

The two missing-resource checks on 2026-07-28, Resource Not Found Is Invalid Params (`modern-resource-not-found-invalid-params`) and No Empty Contents For A Missing Resource (`modern-resource-read-no-empty-contents`), no longer grade a read that a listed resource template can serve. They probe a made-up URI. When a template such as a catch-all `{+uri}` can match that URI and the server answers with a result, the URI may name a resource that exists, so both checks report that they could not run instead of failing (or passing) the server. An error answer is still graded, because then the server itself called the URI missing. When the run has no client listing of the templates, the checks read `resources/templates/list` themselves.
