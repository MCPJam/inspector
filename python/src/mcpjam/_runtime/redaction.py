"""Redacts credential-shaped text from the driver's stderr tail.

A port of the string rules in ``sdk/src/telemetry-redaction.ts``. The tail
can hold output from MCP servers the driver started, which the driver's own
redaction never saw, so the Python side redacts what it shows.
"""

from __future__ import annotations

import re

_HEADER = re.compile(r"\b(authorization|proxy-authorization|cookie|set-cookie)\s*:\s*[^\r\n]*", re.IGNORECASE)
_BEARER = re.compile(r"\bBearer(\s+)(\S+)", re.IGNORECASE)
_TOKEN_NAMES = (
    "access_token|refresh_token|client_secret|id_token|code|code_verifier|"
    "accessToken|refreshToken|clientSecret|idToken|codeVerifier"
)
_QUERY = re.compile(rf"\b({_TOKEN_NAMES})=([^&\s]+)", re.IGNORECASE)
_JSON = re.compile(rf"([\"']?(?:{_TOKEN_NAMES})[\"']?\s*:\s*[\"'])[^\"']*([\"'])", re.IGNORECASE)
_PROSE_WORD = re.compile(r"^[a-z]{1,20}$")
_NAME_VALUE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*=")


def _bearer(match: re.Match[str]) -> str:
    gap, value = match.group(1), match.group(2)
    if _NAME_VALUE.match(value):
        return match.group(0)
    core = re.sub(r"[.,;:!?)\]}]+$", "", value)
    return match.group(0) if _PROSE_WORD.match(core) else f"Bearer{gap}[REDACTED]"


def redact(text: str) -> str:
    """Returns ``text`` with headers, bearer tokens and OAuth values redacted."""
    text = _HEADER.sub(lambda m: f"{m.group(1)}: [REDACTED]", text)
    text = _BEARER.sub(_bearer, text)
    text = _QUERY.sub(r"\1=[REDACTED]", text)
    return _JSON.sub(r"\1[REDACTED]\2", text)
