# Echoes для Hermes

Hermes подключает память не через MCP, а через Python-провайдер: тот же слот, который
занимает OpenViking. Поэтому здесь тонкий мост: интерфейс провайдера переводится в вызовы
CLI, а поиск, счёт и граф остаются в одном месте — в Node-коде.

## Установка

```
mkdir -p ~/.hermes/plugins/echoes
cp integrations/hermes/__init__.py ~/.hermes/plugins/echoes/__init__.py
```

В `~/.hermes/profiles/<профиль>/config.yaml`:

```yaml
plugins:
  enabled:
    - echoes
```

Перезапуск гейтвея (из шелла, не из сессии): `hermes gateway restart`.

## Где лежит база

`<hermes_home>/echoes/memory/memory.db`, права 0600, один файл на профиль.
Кодинг-агенты ходят в тот же файл через MCP, поэтому память общая, а проекты
разделены `projectId`.

## Что провайдер делает

- `system_prompt_block` — статический текст про инструмент `memory`;
- `prefetch` — на первом ходу сессии отдаёт блок контекста целиком (в нём ядро из
  закреплённых записей), дальше только блок `<recalled>` по запросу. Возвращать один
  `<recalled>` всегда нельзя: закреплённые правила живут в ядре и в этот блок не попадают;
- `sync_turn` — каждый ход пишется эпизодом, дистилляцию делает `echoes cycle`;
- `handle_tool_call` — search / add / update / delete / context / list / get / links.

## Что нужно выключить рядом

Встроенную память: `memory.memory_enabled: false` и `memory.user_profile_enabled: false`.
Иначе профиль получает два блока правил и два инструмента `memory`. Перед выключением
закрепите записи, которые обязаны быть в промпте всегда (`echoes edit <id> --pinned`):
они попадают в ядро, и `coreMaxChars` (по умолчанию 3000) их пропускает.
