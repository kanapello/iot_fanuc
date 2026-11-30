"""Event types, who gets them by default and the texts of the messages (in Russian, as the users read them)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import quote


@dataclass(frozen=True)
class EventType:
    roles: frozenset[str]  # who gets it: a role granted on the node of the subject (a machine, a site)
    restores: bool  # its end is announced too ("восстановлено")
    # about the whole installation, not a customer's node: the service (granted on no organization)
    # and the superadmin get it
    installation: bool = False


EVENT_TYPES: dict[str, EventType] = {
    "alarm": EventType(frozenset({"master", "service"}), True),  # statinfo alarm 1
    "warning": EventType(frozenset({"service"}), True),  # statinfo alarm 2 (battery), 3 (fan)
    "collector_offline": EventType(frozenset({"service", "admin"}), True),
    "buffer_lost": EventType(frozenset({"service", "admin"}), False),
    "stop_no_reason": EventType(frozenset({"master"}), True),
    "repair_new": EventType(frozenset({"service"}), False),
    "repair_status": EventType(frozenset({"admin", "master"}), False),
    "maintenance_due": EventType(frozenset({"service"}), False),
    "backup": EventType(frozenset({"service"}), True, installation=True),  # nightly backup, restore check
    # the installation itself (ADR 0015): data arrives late, a collector's buffer grows, the worker does not
    # keep up, a collector is older than supported
    "ingest_lag": EventType(frozenset({"service"}), True, installation=True),
    "collector_buffer": EventType(frozenset({"service"}), True, installation=True),
    "worker_lag": EventType(frozenset({"service"}), True, installation=True),
    "collector_version": EventType(frozenset({"service"}), True, installation=True),
}

WARNINGS = {2: "низкий заряд батареи", 3: "неисправность вентилятора"}
STATUSES = {"accepted": "принята", "in_progress": "в работе", "done": "выполнена", "voided": "аннулирована"}
STATES = {
    "RUN": "работа",
    "IDLE": "ожидание",
    "STOP": "простой",
    "ALARM": "авария",
    "SETUP": "наладка",
    "OFFLINE": "нет связи",
}


def eligible_types(roles: set[str], superadmin: bool = False) -> list[str]:
    """Event types a holder of these roles gets (and can switch off in the profile)."""
    return [name for name, event in EVENT_TYPES.items() if event.roles & roles or (superadmin and event.installation)]


def _link(base_url: str | None, path: str) -> str:
    return f"\n{base_url.rstrip('/')}{path}" if base_url else ""


def machine_title(machine: dict[str, Any]) -> str:
    place = " · ".join(part for part in (machine.get("site_name"), machine.get("area_name")) if part)
    return f"{machine['name']} ({place})" if place else str(machine["name"])


def alarm(machine: dict[str, Any], episode: dict[str, Any] | None, started: datetime, base_url: str | None) -> str:
    detail = ""
    if episode is not None:
        detail = "\n" + " ".join(str(v) for v in (episode.get("code"), episode.get("message")) if v)
    at = quote(started.isoformat(), safe="")
    return f"🔴 Авария — {machine_title(machine)}{detail}" + _link(base_url, f"/alarms?machine={machine['id']}&at={at}")


def warning(machine: dict[str, Any], code: int, base_url: str | None) -> str:
    what = WARNINGS.get(code, f"предупреждение стойки (код {code})")
    return f"⚠️ Предупреждение: {what} — {machine_title(machine)}" + _link(base_url, f"/machines/{machine['id']}")


def collector_offline(collector: dict[str, Any], minutes: int) -> str:
    return f"📡 Коллектор «{collector['name']}» не на связи больше {minutes} мин ({collector_place(collector)})"


def buffer_lost(collector: dict[str, Any]) -> str:
    return (
        f"⚠️ Коллектор «{collector['name']}» ({collector_place(collector)}) запустился с пустым буфером: "
        "данные, не отправленные до этого, потеряны"
    )


def collector_place(collector: dict[str, Any]) -> str:
    return " · ".join(part for part in (collector.get("org_name"), collector.get("site_name")) if part)


def stop_no_reason(machine: dict[str, Any], minutes: int, base_url: str | None) -> str:
    return f"⏸ {machine_title(machine)}: простой {minutes} мин без причины" + _link(
        base_url, f"/operator/{machine['id']}"
    )


def repair_new(request: dict[str, Any], machine: dict[str, Any], base_url: str | None) -> str:
    return f"🛠 Новая заявка №{request['request_id']} — {machine_title(machine)}\n{request['description']}" + _link(
        base_url, f"/repairs?request={request['request_id']}"
    )


def repair_status(request: dict[str, Any], machine: dict[str, Any], base_url: str | None) -> str:
    status = STATUSES.get(request["action"], request["action"])
    executor = f", исполнитель: {request['executor_name']}" if request.get("executor_name") else ""
    return f"🛠 Заявка №{request['request_id']} {status}{executor} — {machine_title(machine)}" + _link(
        base_url, f"/repairs?request={request['request_id']}"
    )


def maintenance_due(plan: dict[str, Any], machine: dict[str, Any], base_url: str | None) -> str:
    remaining = plan["remaining_hours"]
    when = f"осталось {remaining:.0f} ч наработки" if remaining > 0 else f"просрочено на {-remaining:.0f} ч наработки"
    return f"🗓 Подходит ТО «{plan['name']}» — {machine_title(machine)}: {when}" + _link(base_url, "/repairs")


def _ago(moment: datetime, now: datetime) -> str:
    hours = (now - moment).total_seconds() / 3600
    return f"{hours:.0f} ч назад" if hours >= 1 else "меньше часа назад"


def backup_failed(kind: str, run: dict[str, Any]) -> str:
    what = "Ночной бэкап базы" if kind == "backup" else "Проверка восстановления бэкапа (restore-check)"
    reason = f"\n{run['message']}" if run.get("message") else ""
    return f"💾 {what} завершился ошибкой{reason}\nЖурнал: make prod-logs s=backup"


def backup_stale(last_good: dict[str, Any] | None, hours: float, now: datetime) -> str:
    when = f"последний — {_ago(last_good['finished_at'], now)}" if last_good else "ни одного успешного"
    return f"💾 Нет успешного бэкапа базы больше {hours:.0f} ч ({when})\nЖурнал: make prod-logs s=backup"


def backup_restored(kind: str) -> str:
    if kind == "restore_check":
        return "✅ Восстановлено: проверка восстановления бэкапа прошла"
    if kind == "stale":
        return "✅ Восстановлено: свежий бэкап базы есть"
    return "✅ Восстановлено: ночной бэкап базы выполнен"


def _seconds(value: float) -> str:
    return f"{value / 60:.0f} мин" if value >= 120 else f"{value:.0f} с"


def ingest_lag(collector: dict[str, Any], lag_s: float | None, minutes: float) -> str:
    place = collector_place(collector)
    if lag_s is None:
        what = f"данных нет дольше {minutes:.0f} мин, хотя коллектор на связи"
    else:
        what = f"данные приходят с опозданием {_seconds(lag_s)} дольше {minutes:.0f} мин"
    return f"🐢 Задержка приёма — коллектор «{collector['name']}» ({place}): {what}"


def ingest_lag_restored(collector: dict[str, Any]) -> str:
    return f"✅ Восстановлено: данные коллектора «{collector['name']}» ({collector_place(collector)}) приходят вовремя"


def collector_buffer(collector: dict[str, Any], minutes: float) -> str:
    return (
        f"📦 Буфер коллектора «{collector['name']}» ({collector_place(collector)}): {collector['buffer_size']} "
        f"сообщений дольше {minutes:.0f} мин — данные копятся и не уходят на сервер"
    )


def collector_buffer_restored(collector: dict[str, Any]) -> str:
    return (
        f"✅ Восстановлено: буфер коллектора «{collector['name']}» ({collector_place(collector)}) "
        f"разгружен: {collector['buffer_size'] or 0} сообщений"
    )


def worker_lag(worker: dict[str, Any], minutes: float) -> str:
    reasons = []
    if worker["slow"]:
        reasons.append(f"такт {worker['tick_s']:.0f} с дольше {minutes:.0f} мин")
    if worker["queue_late"]:
        reasons.append(
            f"пересчёта таймлайна ждут {worker['queue_machines']} станк. уже {_seconds(worker['queue_wait_s'])}"
        )
    return "⏱ Воркер не успевает: " + "; ".join(reasons) + "\nЖурнал: make prod-logs s=worker"


def worker_restored(worker: dict[str, Any]) -> str:
    return f"✅ Восстановлено: воркер успевает (такт {worker['tick_s'] or 0:.1f} с)"


def collector_version(collector: dict[str, Any], minimum: str) -> str:
    return (
        f"⬆️ Коллектор «{collector['name']}» ({collector_place(collector)}): версия {collector['version']} "
        f"ниже минимально поддерживаемой {minimum} — обновите коллектор"
    )


def collector_version_restored(collector: dict[str, Any]) -> str:
    return f"✅ Восстановлено: коллектор «{collector['name']}» обновлён до версии {collector['version']}"


def restored(event_type: str, subject: dict[str, Any], detail: str | None = None) -> str:
    if event_type == "alarm":
        return f"✅ Восстановлено: авария снята — {machine_title(subject)}"
    if event_type == "warning":
        return f"✅ Восстановлено: предупреждение снято — {machine_title(subject)}"
    if event_type == "collector_offline":
        return f"✅ Восстановлено: коллектор «{subject['name']}» снова на связи ({collector_place(subject)})"
    return f"✅ {machine_title(subject)}: простой без причины закончился — {detail}"
