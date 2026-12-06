# billing-service

Small in-memory billing service used by the API gateway.

Run tests with `npm test` (Node's built-in runner, no dependencies).

Layout:

- `src/handlers.mjs` — action dispatcher, returns `{ data }` or `{ error }`.
- `src/store.mjs` — in-memory invoices and refunds.
- `src/errors.mjs` — application errors.
- `src/ids.mjs` — identifier factory.
- `src/config.mjs` — production configuration from `config/prod.json`.
- `src/flags.mjs` — feature flags.
- `src/logger.mjs` — structured logger.
- `src/money.mjs` — amount helpers.

The service is deliberately dependency-free. Keep it that way.
