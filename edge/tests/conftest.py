from __future__ import annotations

import ctypes
import json
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

HERE = Path(__file__).parent
SCHEMAS_DIR = Path(__file__).resolve().parents[2] / "shared" / "schemas"


class FakeClock:
    def __init__(self, start: float = 1000.0) -> None:
        self.value = start

    def __call__(self) -> float:
        return self.value

    def advance(self, seconds: float) -> None:
        self.value += seconds


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture(scope="session")
def validators() -> dict[str, Draft202012Validator]:
    """Contract validators built from shared/schemas, keyed by schema name."""
    resources: list[tuple[str, Resource[Any]]] = []
    schemas: dict[str, Any] = {}
    for path in SCHEMAS_DIR.glob("*.json"):
        schema = json.loads(path.read_text(encoding="utf-8"))
        schemas[path.stem] = schema
        resource = Resource.from_contents(schema)
        resources += [(schema["$id"], resource), (path.name, resource)]
    registry: Registry[Any] = Registry().with_resources(resources)
    return {name: Draft202012Validator(schema, registry=registry) for name, schema in schemas.items()}


@pytest.fixture
def fake_lib(tmp_path: Path) -> Callable[[str], int]:
    """A freshly built fake Fwlib; returns a counter of calls per FOCAS function."""
    compiler = shutil.which("gcc") or shutil.which("cc")
    if compiler is None:
        pytest.skip("C compiler not available")
    lib_path = tmp_path / "libfakefwlib.so"
    subprocess.run([compiler, "-shared", "-fPIC", "-o", str(lib_path), str(HERE / "fake_fwlib.c")], check=True)
    lib = ctypes.CDLL(str(lib_path))
    lib.fake_calls.restype = ctypes.c_int
    lib.fake_calls.argtypes = [ctypes.c_char_p]
    calls: Any = lambda name: int(lib.fake_calls(name.encode()))  # noqa: E731
    calls.path = str(lib_path)
    return cast(Callable[[str], int], calls)
