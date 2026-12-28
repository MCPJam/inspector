import pytest

from golden import golden_cases
from mcpjam._runtime.redaction import redact


@pytest.mark.parametrize(("text", "expected"), golden_cases("redaction"))
def test_matches_the_engine(text: str, expected: str) -> None:
    assert redact(text) == expected
