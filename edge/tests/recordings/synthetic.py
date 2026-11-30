"""The synthetic recording ``synthetic-0i-md.jsonl``: seven minutes of a 0i-MD as a script, recorded through
the real recording path (FanucFocasDriver -> RecordingLibrary -> Recorder) on a virtual clock.

    python tests/recordings/synthetic.py      # from edge/: writes tests/recordings/synthetic-0i-md.jsonl

Script (seconds from the start):
    0-20      MEM, STOP           connected, waiting
    20-80     START               a part cycle, part counter 100 -> 101 at 80
    80-90     STOP                part change
    90-150    START
    150-180   HOLD                feed hold in the middle of the cycle
    180-210   START               part 102 at 210
    210-240   alarm SV0401        status alarm = 1, the alarm list has SV0401 V-READY OFF
    240-260   STOP                alarm reset
    260-320   START               part 103 at 318
    320-380   no answer           every call EW_SOCKET (-16), reconnects fail
    380-420   MEM, STOP           answers again (the collector reconnects at 381)

Structures are filled through the driver's own ctypes classes, so this checks the recording and replay
path end to end; the decoding against a real control comes with real recordings.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))  # edge/, when run as a script

from collector.drivers.base import Alarm  # noqa: E402
from collector.drivers.fanuc_focas import FanucFocasDriver  # noqa: E402
from collector.drivers.focas_record import Recorder, ReplayClock  # noqa: E402
from collector.messages import MessageFactory  # noqa: E402
from collector.poller import MachinePoller  # noqa: E402

NAME = "synthetic-0i-md"
STARTED = datetime(2026, 12, 1, 8, 0, 0, tzinfo=UTC)
DURATION_S = 420
SIGNALS = ("status", "program", "part_count", "alarms")
EW_SOCKET = -16
ALARM = Alarm("SV0401", "V-READY OFF", "SV")


@dataclass(frozen=True)
class State:
    connected: bool
    run: int  # 1 STOP, 2 HOLD, 3 START
    alarm: bool
    parts: int


def state(t: float) -> State:
    parts = 100 + (t >= 80) + (t >= 210) + (t >= 318)
    if 320 <= t < 380:
        return State(False, 1, False, parts)
    if 210 <= t < 240:
        return State(True, 1, True, parts)
    run = 3 if (20 <= t < 80 or 90 <= t < 150 or 180 <= t < 210 or 260 <= t < 320) else 2 if 150 <= t < 180 else 1
    return State(True, run, False, parts)


def _target(arg: Any) -> Any:
    return getattr(arg, "_obj", arg)


class ScriptedFwlib:
    """Answers the calls of FanucFocasDriver from ``state(clock.t)``, filling its ctypes buffers."""

    def __init__(self, clock: ReplayClock) -> None:
        self._clock = clock

    def __getattr__(self, name: str) -> Any:
        if name.startswith("_"):
            raise AttributeError(name)
        library = self

        class Function:
            def __setattr__(self, key: str, value: Any) -> None:
                pass

            def __call__(self, *args: Any) -> int:
                return library.answer(name, args)

        return Function()

    def answer(self, name: str, args: tuple[Any, ...]) -> int:
        s = state(self._clock.t)
        if name == "cnc_freelibhndl":
            return 0
        if not s.connected:
            return EW_SOCKET
        if name == "cnc_allclibhndl3":
            _target(args[3]).value = 1
            return 0
        out = _target(args[-1])
        if name == "cnc_statinfo":
            out.aut, out.run, out.motion = 1, s.run, int(s.run == 3)
            out.alarm, out.emergency = int(s.alarm), 0
        elif name == "cnc_rdprgnum":
            out.data, out.mdata = 1234, 1234
        elif name == "cnc_exeprgname":
            out.name, out.o_num = b"O1234", 1234
        elif name == "cnc_rdmacro":
            out.datano, out.mcr_val, out.dec_val = 3901, s.parts, 0
        elif name == "cnc_rdalmmsg2":
            count = _target(args[2])
            count.value = 1 if s.alarm else 0
            if s.alarm:
                out[0].alm_no, out[0].type = 401, 6  # SV
                out[0].alm_msg, out[0].msg_len = ALARM.message.encode(), len(ALARM.message)
        else:
            return 1  # EW_FUNC: not part of the minimum
        return 0


class _Sink:
    def publish(self, message: Any) -> None:
        pass


def generate(path: Path) -> None:
    clock = ReplayClock(STARTED)
    meta = {"machine": "m07", "signals": list(SIGNALS), "part_counter": {"source": "macro", "address": 3901},
            "poll_interval_s": 1.0, "note": "synthetic: edge/tests/recordings/synthetic.py"}  # fmt: skip
    recorder = Recorder(path, "synthetic", meta, clock=clock.monotonic, wall=lambda: STARTED)
    driver = FanucFocasDriver("", "synthetic", signals=SIGNALS, library=ScriptedFwlib(clock), recorder=recorder)
    poller = MachinePoller(
        "m07",
        driver,
        MessageFactory("demo", "plant1", "edge-1", "m07"),
        _Sink(),
        signals=SIGNALS,
        now=clock.now,
        monotonic=clock.monotonic,
    )
    for second in range(DURATION_S + 1):
        clock.advance_to(float(second))
        poller.poll_once()
    recorder.close()


if __name__ == "__main__":
    generate(HERE / f"{NAME}.jsonl")
    print(f"written {HERE / f'{NAME}.jsonl'}")
