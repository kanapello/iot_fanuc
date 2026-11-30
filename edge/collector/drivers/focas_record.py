"""Recording and replay of FOCAS calls (ADR 0014): a test bench without a machine.

Recording wraps the loaded Fwlib: every call the driver makes anyway is passed through unchanged and
written to JSONL afterwards — the time, the function, the return code and, for every output buffer,
its raw bytes (hex) and its decoded fields. No call is added. String arguments are never written and
``cnc_allclibhndl3`` keeps none of its arguments, so no IP address or host name reaches the file.

Replay is a library object with the same functions: a call is answered from the recording by copying
the recorded bytes into the buffers of the caller, so the real ``FanucFocasDriver`` decodes them with
its own structures. Each function answers with its latest recorded result at the replay time
(sample and hold, ``tolerance_s`` ahead to catch the calls of one poll): recordings of the probe
and of the collector, with other signals or another order of calls, replay alike.

Format (JSON Lines), version 1::

    {"kind": "focas-recording", "version": 1, "started": "2026-12-01T08:00:00.000Z", "source": "collector", ...}
    {"t": 0.0123, "fn": "cnc_statinfo", "rc": 0, "args": [{"out": {"type": "ODBST", "hex": "...", "fields": {...}}}]}

``t`` — seconds from ``started``; ``args`` — the arguments after the handle (all of them for
``cnc_allclibhndl3`` / ``cnc_freelibhndl``): ``{"in": 3901}`` for a number passed by value,
``{"out": ...}`` for a buffer the library fills, ``null`` for anything not recorded.
"""

from __future__ import annotations

import ctypes
import json
import threading
import time
from bisect import bisect_right
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, TextIO

FORMAT = "focas-recording"
VERSION = 1
EW_FUNC = 1
# Only the arguments of these functions are kept out entirely: the address of the control is among them.
NO_ARGUMENTS = frozenset({"cnc_allclibhndl3"})
# Handle-less functions: their first argument is not the handle.
HANDLE_LESS = frozenset({"cnc_allclibhndl3", "cnc_startupprocess", "cnc_exitprocess"})


def iso(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def describe(value: Any) -> Any:
    """Decoded fields of a ctypes value, for people reading the recording (replay uses the bytes)."""
    if isinstance(value, ctypes.Structure | ctypes.Union):
        return {name: describe(getattr(value, name)) for name, *_ in value._fields_}
    if isinstance(value, ctypes.Array):
        if value._type_ is ctypes.c_char:
            return bytes(value).split(b"\x00", 1)[0].decode("ascii", errors="replace")
        return [describe(item) for item in value]
    if isinstance(value, ctypes._SimpleCData):
        return describe(value.value)
    if isinstance(value, bytes):
        return value.split(b"\x00", 1)[0].decode("ascii", errors="replace")
    return value


def _target(arg: Any) -> Any | None:
    """The ctypes object behind an argument that the library may fill (byref, pointer, array)."""
    obj = getattr(arg, "_obj", None)  # ctypes.byref(...)
    if obj is not None:
        return obj
    if isinstance(arg, ctypes.Array | ctypes.Structure):
        return arg
    if isinstance(arg, ctypes._Pointer):
        return arg.contents
    return None


def _record_arg(function: str, arg: Any) -> dict[str, Any] | None:
    if function in NO_ARGUMENTS:
        return None
    target = _target(arg)
    if target is not None:
        return {"out": {"type": type(target).__name__, "hex": bytes(target).hex(), "fields": describe(target)}}
    if isinstance(arg, ctypes._SimpleCData) and isinstance(arg.value, int):
        return {"in": arg.value}
    if isinstance(arg, int) and not isinstance(arg, bool):
        return {"in": arg}
    return None  # strings, addresses and anything else are not written


class Recorder:
    """Writes the header and one line per call; thread-safe (one file may serve several machines)."""

    def __init__(
        self,
        path: str | Path,
        source: str,
        meta: dict[str, Any] | None = None,
        clock: Callable[[], float] = time.monotonic,
        wall: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._clock = clock
        self._t0 = clock()
        self._lock = threading.Lock()
        self._file: TextIO = self.path.open("w", encoding="utf-8")
        header = {"kind": FORMAT, "version": VERSION, "started": iso(wall()), "source": source, **(meta or {})}
        self._write(header)

    def _write(self, record: dict[str, Any]) -> None:
        with self._lock:
            self._file.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
            self._file.flush()

    def call(self, function: str, code: int, args: tuple[Any, ...]) -> None:
        recorded = args if function in HANDLE_LESS or function == "cnc_freelibhndl" else args[1:]
        self._write(
            {
                "t": round(self._clock() - self._t0, 4),
                "fn": function,
                "rc": int(code),
                "args": [_record_arg(function, a) for a in recorded],
            }
        )

    def close(self) -> None:
        with self._lock:
            self._file.close()


class _RecordedFunction:
    """A library function: the call goes to the real library, then the result is written."""

    _name: str
    _func: Any
    _recorder: Recorder

    def __init__(self, name: str, func: Any, recorder: Recorder) -> None:
        object.__setattr__(self, "_name", name)
        object.__setattr__(self, "_func", func)
        object.__setattr__(self, "_recorder", recorder)

    def __setattr__(self, key: str, value: Any) -> None:  # restype, argtypes go to the real function
        setattr(self._func, key, value)

    def __getattr__(self, key: str) -> Any:
        return getattr(self._func, key)

    def __call__(self, *args: Any) -> Any:
        code = self._func(*args)
        self._recorder.call(self._name, int(code), args)
        return code


class RecordingLibrary:
    """Wraps a loaded Fwlib; the driver uses it exactly as the library itself."""

    def __init__(self, library: Any, recorder: Recorder) -> None:
        self._library = library
        self._recorder = recorder

    def __getattr__(self, name: str) -> Any:
        return _RecordedFunction(name, getattr(self._library, name), self._recorder)


# ---------------------------------------------------------------- replay


class ReplayError(Exception):
    pass


@dataclass(frozen=True)
class Recording:
    header: dict[str, Any]
    calls: list[dict[str, Any]]

    @property
    def started(self) -> datetime:
        return datetime.fromisoformat(self.header["started"])

    @property
    def duration_s(self) -> float:
        return float(self.calls[-1]["t"]) if self.calls else 0.0


def load_recording(path: str | Path) -> Recording:
    lines = [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]
    if not lines or lines[0].get("kind") != FORMAT:
        raise ReplayError(f"{path}: not a FOCAS recording (no '{FORMAT}' header)")
    if lines[0].get("version") != VERSION:
        raise ReplayError(f"{path}: recording version {lines[0].get('version')}, supported {VERSION}")
    return Recording(lines[0], lines[1:])


@dataclass
class ReplayClock:
    """Replay time ``t`` (seconds from the start of the recording) and the moments the collector stamps."""

    base: datetime
    t: float = 0.0

    def now(self) -> datetime:
        return self.base + timedelta(seconds=self.t)

    def monotonic(self) -> float:
        return self.t

    def advance_to(self, t: float) -> None:
        self.t = t


class _ReplayedFunction:
    _library: ReplayLibrary
    _name: str

    def __init__(self, library: ReplayLibrary, name: str) -> None:
        object.__setattr__(self, "_library", library)
        object.__setattr__(self, "_name", name)

    def __setattr__(self, key: str, value: Any) -> None:  # restype, argtypes: nothing to set
        pass

    def __call__(self, *args: Any) -> int:
        return int(self._library.answer(self._name, args))


class ReplayLibrary:
    """Answers FOCAS calls from a recording at the time of ``clock``."""

    def __init__(self, recording: Recording, clock: ReplayClock, tolerance_s: float = 0.5) -> None:
        self._clock = clock
        self._tolerance_s = tolerance_s
        self._by_function: dict[str, list[dict[str, Any]]] = {}
        for call in recording.calls:
            self._by_function.setdefault(call["fn"], []).append(call)
        self._times = {name: [float(c["t"]) for c in calls] for name, calls in self._by_function.items()}
        self.calls: list[str] = []  # what the driver asked for, in order (tests)

    def __getattr__(self, name: str) -> _ReplayedFunction:
        if name.startswith("_"):
            raise AttributeError(name)
        return _ReplayedFunction(self, name)

    def answer(self, function: str, args: tuple[Any, ...]) -> int:
        self.calls.append(function)
        recorded = self._by_function.get(function)
        if not recorded:
            return EW_FUNC  # never recorded: as a control without this function
        index = bisect_right(self._times[function], self._clock.t + self._tolerance_s) - 1
        call = recorded[max(index, 0)]  # before its first record: the first one
        given = args if function in HANDLE_LESS or function == "cnc_freelibhndl" else args[1:]
        for arg, saved in zip(given, call["args"], strict=False):
            if saved is None or "out" not in saved:
                continue
            target = _target(arg)
            if target is None:
                continue
            data = bytes.fromhex(saved["out"]["hex"])
            ctypes.memmove(ctypes.addressof(target), data, min(len(data), ctypes.sizeof(target)))
        return int(call["rc"])
