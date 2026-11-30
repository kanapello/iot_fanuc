"""Collector configuration (YAML -> pydantic)."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Identifier = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")]

# What the collector reads from a machine. The minimum keeps the timeline and OEE working;
# feed, spindle speed and spindle load are read only when listed explicitly (ADR 0007).
Signal = Literal["status", "program", "part_count", "alarms", "feed_actual", "spindle_speed", "spindle_load"]
MINIMAL_SIGNALS: tuple[Signal, ...] = ("status", "program", "part_count", "alarms")


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MqttConfig(_Model):
    host: str
    # TLS by default: the broker of a cloud server is reached over the internet (ADR 0010). The server
    # certificate is checked against the system root CAs; ``ca_file`` replaces them with an own CA
    # (a self-signed test certificate, a corporate CA). Plain MQTT only inside the server's own network.
    tls: bool = True
    port: int = Field(default=0, ge=0, le=65535)  # 0: 8883 with TLS, 1883 without
    ca_file: str | None = None
    username: str | None = None
    password_env: str | None = None
    keepalive_s: int = 30

    @model_validator(mode="after")
    def _port_and_ca(self) -> MqttConfig:
        if self.port == 0:
            self.port = 8883 if self.tls else 1883
        if self.ca_file is not None:
            if not self.tls:
                raise ValueError("ca_file needs tls: true")
            if not Path(self.ca_file).is_file():
                raise ValueError(f"ca_file not found: {self.ca_file}")
        return self


class FocasConfig(_Model):
    library_path: str


class BufferConfig(_Model):
    """Store-and-forward buffer settings."""

    path: str = "./data/buffer.db"
    # Not longer than 7 days: the server compresses telemetry after 30 days and late
    # data must never reach a compressed chunk (ARCHITECTURE.md 3.6, 5.3).
    max_age_days: int = Field(default=7, ge=1, le=7)


class PartCounterConfig(_Model):
    source: Literal["macro", "param"] = "macro"
    address: int = 3901


class _MachineBase(_Model):
    id: Identifier
    name: str | None = None
    poll_interval_ms: int = Field(default=1000, ge=100)
    signals: list[Signal] = Field(default_factory=lambda: list(MINIMAL_SIGNALS))

    @field_validator("signals")
    @classmethod
    def _status_is_always_read(cls, value: list[Signal]) -> list[Signal]:
        if "status" not in value:
            raise ValueError("'status' (cnc_statinfo) is always read: the timeline depends on it")
        return list(dict.fromkeys(value))


class FanucFocasMachine(_MachineBase):
    driver: Literal["fanuc_focas"]
    ip: str
    port: int = 8193
    # 1 s by default; 2-5 s for a control that answers slowly. Faster is not allowed.
    poll_interval_ms: int = Field(default=1000, ge=1000, le=5000)
    part_counter: PartCounterConfig = PartCounterConfig()
    # Write every FOCAS call the driver makes, with its result, to this JSONL file (ADR 0014): the calls
    # stay the same, nothing is added; no address of the control is written. Off by default.
    record: str | None = None


class ReplayMachine(_MachineBase):
    """The real Fanuc driver over a recording of FOCAS calls instead of a control (ADR 0014)."""

    driver: Literal["replay"]
    recording: str
    # 0: as fast as possible; 1: with the pauses of the recording; 2: twice as fast, and so on
    speed: float = Field(default=0.0, ge=0)
    # False: the recording is moved in time to end now (fast) or to start now (with pauses);
    # True: the moments of the recording as they were (tests)
    keep_time: bool = False
    part_counter: PartCounterConfig = PartCounterConfig()


class SimulatorMachine(_MachineBase):
    driver: Literal["simulator"]
    profile: str = "milling_normal"
    offset_s: float = 0.0
    time_scale: float = Field(default=1.0, gt=0)
    # Demo history: on the very first start replay this many past hours with historical timestamps.
    # At most 28 days: telemetry is compressed after 30 days and late data must not reach a compressed
    # chunk (ARCHITECTURE.md 3.6). The history goes the usual way: buffer -> broker -> ingest.
    backfill_hours: float = Field(default=0.0, ge=0, le=672)
    # The last ``backfill_detail_hours`` are replayed with ``backfill_step_s``, the older part with
    # ``backfill_long_step_s`` (not finer than 30 s: weeks of history at a fine step are too much data).
    backfill_step_s: float = Field(default=5.0, gt=0)
    backfill_detail_hours: float = Field(default=72.0, ge=0, le=72)
    backfill_long_step_s: float = Field(default=30.0, ge=30)
    # Demo of a machine "worse than usual": from ``recent_hours`` before the first start on, the machine
    # follows ``recent_profile`` (another scenario) instead of ``profile``. Off by default.
    recent_profile: str | None = None
    recent_hours: float = Field(default=0.0, ge=0, le=672)

    def backfill_step(self, lag_s: float) -> float:
        """Replay step at ``lag_s`` seconds before the present."""
        return self.backfill_step_s if lag_s <= self.backfill_detail_hours * 3600 else self.backfill_long_step_s

    @model_validator(mode="after")
    def _recent_needs_hours(self) -> SimulatorMachine:
        if (self.recent_profile is None) != (self.recent_hours == 0):
            raise ValueError("recent_profile and recent_hours go together")
        return self


MachineConfig = Annotated[FanucFocasMachine | SimulatorMachine | ReplayMachine, Field(discriminator="driver")]


class CollectorConfig(_Model):
    org: Identifier  # organization code
    site: Identifier  # site code inside the organization
    collector_id: Identifier
    mqtt: MqttConfig
    focas: FocasConfig | None = None
    buffer: BufferConfig = BufferConfig()
    keyframe_interval_s: float = Field(default=10.0, gt=0)
    scenarios_dir: str | None = None
    machines: list[MachineConfig] = Field(min_length=1)


def load_config(path: str | Path) -> CollectorConfig:
    with open(path, encoding="utf-8") as fh:
        raw = yaml.safe_load(fh)
    return CollectorConfig.model_validate(raw)
