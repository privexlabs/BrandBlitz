# Database timeouts

The API configures PostgreSQL statement timeouts to prevent slow queries from holding connections indefinitely.

## Pool settings

Configured in `apps/api/src/db/index.ts`:

- Default API pool: `statement_timeout=30000` (30s), `idle_in_transaction_session_timeout=30000`, `connectionTimeoutMillis=5000`.
- Long-running payout pool: `statement_timeout=300000` (5m) for payout processing jobs that may perform legitimate longer transactions.

## Operational notes

- Keep request-path queries on the default pool.
- Use the long pool only for background payout work that needs a higher ceiling.
- If a query hits the timeout, PostgreSQL cancels it and the API logs the error; callers should handle retries/idempotency as appropriate.
