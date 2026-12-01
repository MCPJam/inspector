from typing import Any

import pytest

from golden import golden_cases
from mcpjam import select_elicitation_form_schema


@pytest.mark.parametrize(("case", "expected"), golden_cases("elicitation-form-schema"))
def test_matches_the_engine(case: dict[str, Any], expected: dict[str, Any]) -> None:
    extension_forms = case["options"]["extensionForms"]
    assert select_elicitation_form_schema(case["params"], extension_forms=extension_forms) == expected
