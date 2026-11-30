"""Every name ``sdk/src/driver/exports.list`` and ``members.ts`` classify as
``python`` exists in the package, under its snake_case name.

The SDK's export check proves every TypeScript export is classified; this
proves a ``python`` classification isn't a claim the package can't back.
"""

from __future__ import annotations

import re
import typing
from pathlib import Path

import mcpjam

DRIVER = Path(__file__).resolve().parents[2] / "sdk" / "src" / "driver"

#: Error members Python gives every exception: ``str(error)`` and its type's name.
EXCEPTION_MEMBERS = {"message", "name"}


def snake(name: str) -> str:
    """The Python name for a TypeScript one: ``parseLLMString`` is
    ``parse_llm_string``; "OAuth" and "JUnit" are one word each, as the
    generator has them."""
    name = name.replace("OAuth", "Oauth").replace("JUnit", "Junit")
    name = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", name)
    return re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1_\2", name).lower()


def python_exports() -> list[str]:
    names: list[str] = []
    for line in (DRIVER / "exports.list").read_text().splitlines():
        if not line.startswith("#") and line.endswith("\tpython"):
            names.append(line.split("\t")[0].split(":", 1)[1])
    return names


def python_members() -> list[tuple[str, str]]:
    """``(class, member)`` for every member a ``members.ts`` table marks PYTHON."""
    found: list[tuple[str, str]] = []
    source = (DRIVER / "members.ts").read_text()
    for table in re.finditer(r"^  (\w+): \{\n((?:    .*\n)+?)  \},", source, re.M):
        for side in re.finditer(r"(?:instance|static): \{(.*?)\}\s*satisfies", table.group(2), re.S):
            found += [
                (table.group(1), member)
                for member, kind in re.findall(r"(\w+): (\w+),", side.group(1))
                if kind == "PYTHON"
            ]
    return found


def has_member(owner: type, member: str) -> bool:
    if hasattr(owner, member):
        return True
    return any(member in typing.get_type_hints(klass) for klass in owner.__mro__ if klass is not object)


def test_every_python_export_exists() -> None:
    names = python_exports()
    assert names
    missing = [name for name in names if not hasattr(mcpjam, name) and not hasattr(mcpjam, snake(name))]
    assert missing == []


def test_every_python_member_exists() -> None:
    members = python_members()
    assert members
    missing: list[str] = []
    for owner_name, member in members:
        owner = getattr(mcpjam, owner_name, None)
        if not isinstance(owner, type):
            missing.append(f"{owner_name} (not a class in mcpjam)")
        elif issubclass(owner, BaseException) and member in EXCEPTION_MEMBERS:
            continue
        elif not has_member(owner, snake(member)):
            missing.append(f"{owner_name}.{member}")
    assert missing == []
