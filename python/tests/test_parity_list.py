"""Every name ``sdk/src/driver/exports.list`` and ``members.ts`` classify as
``python`` exists in the package, under its snake_case name.

The SDK's export check proves every TypeScript export is classified; this
proves a ``python`` classification isn't a claim the package can't back.
"""

from __future__ import annotations

import inspect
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


def python_members(source: str | None = None) -> list[tuple[str, str, str]]:
    """``(class, side, member)`` for every member a ``members.ts`` table marks
    PYTHON; ``side`` is ``instance`` or ``static``."""
    found: list[tuple[str, str, str]] = []
    source = (DRIVER / "members.ts").read_text() if source is None else source
    # Blank lines may sit inside a table.
    for table in re.finditer(r"^  (\w+): \{\n((?:    .*\n|\n)+?)  \},", source, re.M):
        for side in re.finditer(r"(instance|static): \{(.*?)\}\s*satisfies", table.group(2), re.S):
            found += [
                (table.group(1), side.group(1), member)
                for member, kind in re.findall(r"(\w+): (\w+),", side.group(2))
                if kind == "PYTHON"
            ]
    return found


def python_name(name: str) -> str:
    """A class or constant keeps its TypeScript name; a function is snake_case."""
    return name if name[0].isupper() else snake(name)


def has_member(owner: type, member: str) -> bool:
    if hasattr(owner, member):
        return True
    return any(member in typing.get_type_hints(klass) for klass in owner.__mro__ if klass is not object)


def is_static(owner: type, member: str) -> bool:
    """Whether ``owner.member`` works without an instance: a class or static
    method, or a plain class attribute."""
    found = next((vars(klass)[member] for klass in owner.__mro__ if member in vars(klass)), None)
    if found is None:
        return False
    return isinstance(found, (classmethod, staticmethod)) or not (
        inspect.isfunction(found) or isinstance(found, property)
    )


def test_every_python_export_exists() -> None:
    names = python_exports()
    assert names
    missing = [name for name in names if not hasattr(mcpjam, python_name(name))]
    assert missing == []


def test_every_python_member_exists() -> None:
    members = python_members()
    assert members
    missing: list[str] = []
    for owner_name, side, member in members:
        owner = getattr(mcpjam, owner_name, None)
        if not isinstance(owner, type):
            missing.append(f"{owner_name} (not a class in mcpjam)")
        elif issubclass(owner, BaseException) and member in EXCEPTION_MEMBERS:
            continue
        elif not has_member(owner, snake(member)):
            missing.append(f"{owner_name}.{member}")
        elif side == "static" and not is_static(owner, snake(member)):
            missing.append(f"{owner_name}.{member} (static in TypeScript, not on the Python class)")
    assert missing == []


def test_a_member_table_with_a_blank_line_is_still_read() -> None:
    source = "  Foo: {\n    instance: {\n      bar: PYTHON,\n\n      baz: PYTHON,\n    } satisfies X,\n  },\n"
    assert python_members(source) == [("Foo", "instance", "bar"), ("Foo", "instance", "baz")]


def test_a_static_member_must_work_on_the_class() -> None:
    class Owner:
        LIMIT = 3

        @classmethod
        def make(cls) -> None: ...

        def run(self) -> None: ...

    assert is_static(Owner, "make") and is_static(Owner, "LIMIT")
    assert not is_static(Owner, "run")
