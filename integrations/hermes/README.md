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
- `prefetch` — поиск по последнему сообщению, в контекст идёт только блок `<recalled>`;
- `sync_turn` — каждый ход пишется эпизодом, дистилляцию делает `echoes cycle`;
- `handle_tool_call` — search / add / context / list / get / links.
