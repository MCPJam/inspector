from mcpjam._runtime.redaction import redact


def test_redacts_headers_bearer_tokens_and_oauth_values() -> None:
    text = 'Authorization: Bearer sk_live_123\nfetch ?code=abc&state=x\n{"access_token": "tok"}'
    out = redact(text)
    assert "sk_live_123" not in out
    assert "code=[REDACTED]" in out
    assert '"access_token": "[REDACTED]"' in out


def test_keeps_prose_after_the_word_bearer() -> None:
    assert redact("Bearer token required") == "Bearer token required"
    assert redact("Bearer abc.def-123") == "Bearer [REDACTED]"
