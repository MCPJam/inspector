"""Which schema an MRTR elicitation form is answered and validated against.

A port of ``selectElicitationFormSchema`` from
``sdk/src/mcp-client-manager/elicitation-form-schema.ts``, so a
``select_form_schema`` callback can use it without a driver round trip. The
shared golden fixture ``elicitation-form-schema`` checks it against the engine.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, cast

OPENAI_ELICITATION_EXTENSION = "openai/elicitation"


def select_elicitation_form_schema(params: Mapping[str, Any] | None, *, extension_forms: bool) -> dict[str, Any]:
    """``{"kind": "schema", "source": ..., "schema": ...}`` or
    ``{"kind": "unsupported", "reason": ...}``.

    OpenAI's extended forms carry their real schema in
    ``_meta["openai/elicitation"].requestedSchema``; a plain MCP form uses
    ``requestedSchema``. As in TypeScript, ``schema`` is absent when the
    form has no ``requestedSchema``.
    """
    meta = params.get("_meta") if params is not None else None
    if not isinstance(meta, Mapping) or OPENAI_ELICITATION_EXTENSION not in meta:
        core: dict[str, Any] = {"kind": "schema", "source": "core"}
        if params is not None and "requestedSchema" in params:
            core["schema"] = params["requestedSchema"]
        return core
    if not extension_forms:
        return {"kind": "unsupported", "reason": "extension-forms-off"}
    extension = cast(Mapping[str, Any], meta)[OPENAI_ELICITATION_EXTENSION]
    schema = cast(Mapping[str, Any], extension).get("requestedSchema") if isinstance(extension, Mapping) else None
    if (
        not isinstance(schema, Mapping)
        or cast(Mapping[str, Any], schema).get("type") != "object"
        or not isinstance(cast(Mapping[str, Any], schema).get("properties"), Mapping)
    ):
        return {"kind": "unsupported", "reason": "extension-schema-invalid"}
    return {"kind": "schema", "source": OPENAI_ELICITATION_EXTENSION, "schema": schema}
