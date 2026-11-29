# Замороженные образцы сообщений v1

Сообщения в том виде, в каком их отправляет коллектор контракта v1 (ADR 0013). Каждый файл —
`{"topic": …, "payload": …}`: топик MQTT и тело сообщения. Новый сервер обязан принимать их все:
коллекторы в цехах обновляются не сразу.

**Образцы не меняются и не удаляются — только добавляются.** Контрольные суммы — в `SHA256SUMS`; тест
`backend/tests/test_contract_compat.py` падает, если образец изменён, удалён или новый не внесён в список
(`sha256sum *.json > SHA256SUMS` после добавления нового файла).

| Файл | Что |
|---|---|
| `telemetry.json` | снимок со всеми сигналами (статус, программа, счётчик, аварии, подача, обороты, нагрузка) |
| `telemetry-minimal-signals.json` | минимальный набор сигналов по умолчанию (ADR 0007) |
| `telemetry-alarm.json` | снимок во время аварии |
| `telemetry-disconnected.json` | стойка не отвечает: только `connected: false` |
| `telemetry-unknown-field.json` | коллектор v1 поновее: в `data` необязательное поле, которого сервер не знает |
| `event-alarm_raised.json`, `event-alarm_cleared.json` | авария объявлена и снята (код, текст, категория) |
| `event-connection_lost.json`, `event-connection_restored.json` | связь со стойкой потеряна и восстановлена |
| `event-program_changed.json` | смена программы |
| `heartbeat.json` | heartbeat нынешнего коллектора: версия, аптайм, размер буфера, эпоха буфера, станки |
| `heartbeat-without-epoch.json` | без `epoch` (коллекторы до эпохи буфера) |
| `heartbeat-without-buffer-size.json` | без `buffer_size` |
| `heartbeat-minimal.json` | только обязательные `version` и `uptime_s` |

Образцы получены из кода коллектора 0.4.0 (симулятор → опрос → `MessageFactory`, `run_heartbeat`);
варианты heartbeat — из того же сообщения без полей.
