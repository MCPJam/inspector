"""Generates ``mcpjam/_generated/sync_api.py`` from the async API.

Each public class in ``mcpjam._api`` gets a sync twin with the same name and
typed signatures:

- coroutine methods become blocking methods that run on the driver's loop, and
  results that are API objects come back as their sync twins;
- plain methods, the iteration protocol and annotated attributes pass through;
- a class the client creates gets a constructor that uses the sync driver.

Run with ``uv run python scripts/generate_sync.py``; ``--check`` fails when the
file is stale. Regenerate after ``npm run generate`` changes the async API.
"""

from __future__ import annotations

import argparse
import inspect
import keyword
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

from mcpjam._generated import protocol
from mcpjam._runtime.remote import Remote

OUT = Path(__file__).resolve().parents[1] / "src" / "mcpjam" / "_generated" / "sync_api.py"
DUNDERS = ("__getitem__", "__iter__", "__len__")
TYPING = {"Any", "Literal"}
ABC = {"Awaitable", "Callable", "Coroutine", "Iterator", "Mapping", "Sequence"}
BUILTINS = {"bool", "bytes", "dict", "float", "int", "list", "None", "object", "str", "tuple", "type"}
IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def api_classes() -> list[type[Remote]]:
    """The public engine-backed classes ``mcpjam`` exports (not the generated mixins)."""
    import mcpjam

    found = [
        value
        for name in mcpjam.__all__
        if inspect.isclass(value := getattr(mcpjam, name))
        and issubclass(value, Remote)
        and value.__module__.startswith("mcpjam.")
        and value.__module__ != protocol.__name__
    ]
    return sorted(found, key=lambda cls: cls.__name__)


def own_mro(cls: type) -> list[type]:
    """The class and its bases, up to (not including) ``Remote``."""
    return [base for base in cls.__mro__ if base not in (Remote, object) and issubclass(base, Remote)]


def members(cls: type) -> dict[str, Any]:
    """Public members, nearest definition first."""
    found: dict[str, Any] = {}
    for base in own_mro(cls):
        for name, value in vars(base).items():
            # Overrides of the runtime's own interface (`wire_ref`) aren't API.
            public = (not name.startswith("_") or name in DUNDERS) and name not in vars(Remote)
            kinds = (classmethod, property)
            if public and name not in found and (callable(value) or isinstance(value, kinds)):
                found[name] = value
    return dict(sorted(found.items()))


def attributes(cls: type) -> dict[str, str]:
    found: dict[str, str] = {}
    for base in own_mro(cls):
        for name, annotation in vars(base).get("__annotations__", {}).items():
            if not name.startswith("_") and name not in found:
                found[name] = str(annotation)
    return dict(sorted(found.items()))


def function_source(name: str) -> Callable[..., Any]:
    """The async function ``mcpjam`` exports under ``name``."""
    import mcpjam

    return cast(Callable[..., Any], getattr(mcpjam, name, getattr(protocol, name)))


def client_created(cls: type) -> bool:
    return any("_new_params" in vars(base) for base in own_mro(cls))


class Emitter:
    def __init__(self, classes: list[type[Remote]]) -> None:
        self.names = {cls.__name__ for cls in classes}
        self.modules = {cls.__name__: cls.__module__ for cls in classes}
        #: Each name a signature uses, with the module to import it from.
        self.used: dict[str, str] = {}
        #: The ``mcpjam._sync`` helpers module functions use.
        self.sync_helpers: set[str] = set()

    def annotation(self, text: str, scope: Callable[..., Any] | type) -> str:
        """The async annotation with ``Remote`` arguments taken as sync objects.

        Names resolve in the module that defines ``scope``.
        """
        mapped = re.sub(r"\bRemote\b", "SyncObject[Any]", text)
        namespace = vars(sys.modules[scope.__module__])
        # Words inside string literals (Literal["none", ...]) aren't names.
        names = IDENTIFIER.findall(re.sub(r"\"[^\"]*\"|'[^']*'", "", mapped))
        for name in names:
            skip = keyword.iskeyword(name) or name in BUILTINS | ABC | TYPING | self.names | {"SyncObject"}
            if skip or name in self.used:
                continue
            if name not in namespace:
                raise SystemExit(f"{name} appears in a signature but isn't defined in {scope.__module__}.")
            value = namespace[name]
            self.used[name] = value.__module__ if inspect.isclass(value) else scope.__module__
        self.used.update({name: "" for name in names if name in ABC | TYPING})
        return mapped

    def parameters(
        self, fn: Callable[..., Any], drop_private: bool, skip: int = 1, unwrap: str = "self._remote"
    ) -> tuple[str, str]:
        """``(signature, call arguments)``, without the first ``skip`` parameters
        (``self`` or ``cls``). ``unwrap`` turns a sync argument into its async object."""
        signature, arguments, keyword_only = [], [], False
        for parameter in list(inspect.signature(fn).parameters.values())[skip:]:
            if drop_private and (parameter.name.startswith("_") or parameter.name in ("driver", "handle")):
                continue
            if parameter.kind is parameter.VAR_POSITIONAL or parameter.kind is parameter.VAR_KEYWORD:
                raise SystemExit(f"{fn.__qualname__}: *args and **kwargs aren't supported.")
            if parameter.kind is parameter.KEYWORD_ONLY and not keyword_only:
                signature.append("*")
                keyword_only = True
            text = parameter.name
            annotation = str(parameter.annotation) if parameter.annotation is not parameter.empty else "Any"
            text += f": {self.annotation(annotation, fn)}"
            if parameter.default is not parameter.empty:
                text += f" = {parameter.default!r}"
            signature.append(text)
            value = parameter.name
            if annotation == "Remote":
                value = f"{unwrap}({parameter.name})"
                if unwrap == "unwrap":
                    self.sync_helpers.add("unwrap")
            elif self.names_api(annotation):
                raise SystemExit(
                    f"{fn.__qualname__}: parameter {parameter.name} is typed {annotation}; "
                    "only a bare Remote parameter can be unwrapped."
                )
            arguments.append(f"{parameter.name}={value}" if keyword_only else value)
        return ", ".join(signature), ", ".join(arguments)

    def returns(self, fn: Callable[..., Any]) -> str:
        annotation = inspect.signature(fn).return_annotation
        return "Any" if annotation is inspect.Signature.empty else str(annotation)

    def names_api(self, annotation: str) -> bool:
        """Whether ``annotation`` mentions ``Remote`` or an API class."""
        return any(name in self.names | {"Remote"} for name in IDENTIFIER.findall(annotation))

    def result(self, expression: str, annotation: str, fn: Callable[..., Any]) -> str:
        """Wraps results that are API objects: ``X``, ``X | None`` or ``list[X]``."""
        if annotation in self.names:
            return f"{annotation}._wrap({expression}, self._driver)"
        optional = re.fullmatch(r"(\w+) \| None", annotation)
        if optional and optional.group(1) in self.names:
            return f"self._wrap_optional({optional.group(1)}, {expression})"
        listed = re.fullmatch(r"list\[(\w+)\]", annotation)
        if listed and listed.group(1) in self.names:
            return f"self._wrap_list({listed.group(1)}, {expression})"
        if self.names_api(annotation):
            raise SystemExit(
                f"{fn.__qualname__} returns {annotation}; only X, X | None and list[X] of an API class "
                "come back as sync twins."
            )
        return expression

    def classmethod(self, owner: str, name: str, fn: Callable[..., Any]) -> list[str]:
        """A factory such as ``PromptResult.error``. Its result gets a driver on first use."""
        signature, arguments = self.parameters(fn, drop_private=False)
        returns = self.returns(fn)
        lines = ["    @classmethod", f"    def {name}(cls, {signature}) -> {self.annotation(returns, fn)}:"]
        doc = inspect.getdoc(fn)
        if doc:
            lines.append(f'        """{doc}"""')
        call = f"Async{owner}.{name}({arguments})"
        lines.append(f"        return cls._wrap({call}, None)" if returns == owner else f"        return {call}")
        return lines

    def function(self, name: str) -> list[str]:
        """A blocking twin of a module-level engine function; a hand-written
        override in ``mcpjam`` (such as ``upload_eval_artifact``) wins."""
        fn = function_source(name)
        signature, arguments = self.parameters(fn, drop_private=False, skip=0, unwrap="unwrap")
        returns = self.returns(fn)
        lines = [f"def {name}({signature}) -> {self.annotation(returns, fn)}:"]
        doc = inspect.getdoc(fn)
        if doc:
            lines.append(f'    """{doc}"""')
        # block_on refuses a caller with a running loop and keeps its context (call_timeout).
        call = f"_async_{name}({arguments})"
        if returns in self.names:
            self.sync_helpers.add("wrap")
            result = f"driver.block_on({call})"
            return [*lines, "    driver = default_driver_sync()", f"    return wrap({returns}, {result}, driver)"]
        if self.names_api(returns):
            raise SystemExit(f"{fn.__qualname__} returns {returns}; a module function returns only X of an API class.")
        lines.append(f"    return default_driver_sync().block_on({call})")
        return lines

    def method(self, name: str, fn: Callable[..., Any]) -> list[str]:
        signature, arguments = self.parameters(fn, drop_private=False)
        returns = self.returns(fn)
        params = f"self, {signature}" if signature else "self"
        lines = [f"    def {name}({params}) -> {self.annotation(returns, fn)}:"]
        doc = inspect.getdoc(fn)
        if doc:
            lines.append(f'        """{doc}"""')
        call = f"self._mcpjam_async.{name}({arguments})"
        if inspect.iscoroutinefunction(fn):
            call = f"self._run({call})"
        lines.append(f"        return {self.result(call, returns, fn)}")
        return lines

    def klass(self, cls: type[Remote]) -> list[str]:
        name = cls.__name__
        lines = [f"class {name}(SyncObject[Async{name}]):"]
        doc = inspect.getdoc(cls)
        if doc:
            lines.append(f'    """{doc}"""')
        if client_created(cls):
            signature, arguments = self.parameters(vars(cls)["__init__"], drop_private=True)
            takes_adapter = "_adapter" in inspect.signature(cls).parameters
            extra = ", _adapter=self._execute_adapter(driver)" if takes_adapter else ""
            lines += [
                "",
                f"    def __init__(self, {signature}) -> None:",
                "        driver = default_driver_sync()",
                f"        super().__init__(Async{name}({arguments}, driver=driver{extra}), driver)",
            ]
        for attribute, annotation in attributes(cls).items():
            lines += [
                "",
                "    @property",
                f"    def {attribute}(self) -> {self.annotation(annotation, cls)}:",
                f"        return self._mcpjam_async.{attribute}",
            ]
        for member, fn in members(cls).items():
            if isinstance(fn, property):
                getter = cast(Callable[..., Any], fn.fget)
                lines += [
                    "",
                    "    @property",
                    f"    def {member}(self) -> {self.annotation(self.returns(getter), getter)}:",
                    f"        return self._mcpjam_async.{member}",
                ]
            elif isinstance(fn, classmethod):
                lines += ["", *self.classmethod(name, member, cast(Callable[..., Any], fn.__func__))]
            else:
                lines += ["", *self.method(member, fn)]
        return lines

    def imports(self) -> list[str]:
        lines = []
        abc = sorted(name for name in self.used if name in ABC)
        if abc:
            lines.append(f"from collections.abc import {', '.join(abc)}")
        typing = sorted({"Any"} | {name for name in self.used if name in TYPING})
        lines += [f"from typing import {', '.join(typing)}", ""]
        lines += [
            f"from {self.modules[name].replace('mcpjam.', '..')} import {name} as Async{name}"
            for name in sorted(self.names)
        ]
        by_module: dict[str, list[str]] = {}
        for name, module in sorted(self.used.items()):
            if module:
                by_module.setdefault(module.replace("mcpjam.", ".."), []).append(name)
        for module, names in sorted(by_module.items()):
            lines.append(f"from {module} import {', '.join(names)}")
        for name in protocol.FUNCTIONS:
            module = function_source(name).__module__.replace("mcpjam.", "..")
            lines.append(f"from {module} import {name} as _async_{name}")
        helpers = ", ".join(["SyncObject", *sorted(self.sync_helpers)])
        lines += ["from .._runtime.remote import default_driver_sync", f"from .._sync import {helpers}"]
        return lines


def render() -> str:
    classes = api_classes()
    emitter = Emitter(classes)
    bodies = [emitter.klass(cls) for cls in classes]
    bodies += [emitter.function(name) for name in protocol.FUNCTIONS]
    out = [
        '"""The sync API. Generated by python/scripts/generate_sync.py; do not edit."""',
        "",
        "from __future__ import annotations",
        "",
        *emitter.imports(),
    ]
    for body in bodies:
        out += ["", "", *body]
    exported = sorted([cls.__name__ for cls in classes] + list(protocol.FUNCTIONS))
    out += ["", "", f"__all__ = {exported!r}", ""]
    return format_source("\n".join(out))


def format_source(source: str) -> str:
    result = subprocess.run(
        [sys.executable, "-m", "ruff", "format", "--stdin-filename", str(OUT), "-"],
        input=source,
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="fail if the generated file is stale")
    source = render()
    if parser.parse_args().check:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != source:
            print(f"{OUT.name} is stale. Run: uv run python scripts/generate_sync.py", file=sys.stderr)
            return 1
        return 0
    OUT.write_text(source, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
