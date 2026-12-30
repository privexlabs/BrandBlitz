# Graceful shutdown runbook

This runbook covers API/worker shutdown behavior for deploys and restarts.

## Expected behavior

- On `SIGTERM`/`SIGINT`, the process stops accepting new work and begins shutdown.
- API server: stops accepting new HTTP connections, stops health readiness (`/health` returns 503 while shutting down), waits for in-flight requests to drain, then closes queues/DB/Redis.
- BullMQ worker: stops accepting new jobs, waits for active jobs to finish (`worker.close()`), then closes queues/DB/Redis and drains the Stellar HTTP agent.
- A 60-second force-exit ceiling prevents hung shutdowns. Forced exits are logged.

## Manual test

1. Start API and worker against a local Postgres/Redis.
2. Enqueue a long-running payout job (or add a temporary sleep in a local-only test worker).
3. Send `SIGTERM` to the worker process while the job is active.
4. Verify logs show:
   - shutdown signal received
   - worker close awaited
   - `Worker shutdown complete` with drained/total worker counts
5. Confirm the job is not left active without a terminal state after retry/idempotency rules run.
6. Repeat for the API process and confirm `/health` returns `503` during drain.

## Payout safety

Payout jobs must remain idempotent. A forced kill after the timeout can interrupt an in-flight payout, so job handlers and DB status checks must prevent double-payment on retry.
