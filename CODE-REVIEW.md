# Code review & stabilization report

## Test results in this package

- JavaScript syntax: 48 files PASS.
- Backend HTTP integration: 61 PASS, 0 FAIL.
- Frontend smoke: 21 PASS, 0 FAIL.
- PostgreSQL adapter contract: 3 PASS, 0 FAIL.
- PostgreSQL startup contract: 1 PASS, 0 FAIL.
- Total behavioral checks: 86 PASS, 0 FAIL.

The PostgreSQL tests use a deterministic fake Pool. A live connection to a Render PostgreSQL instance was not available in this environment, so live network, TLS, database quota and deployment behavior must still be verified after adding `DATABASE_URL` on Render.

## Fixes in this revision

1. PostgreSQL startup no longer requires bootstrap account passwords when an existing database row is already present. Bootstrap credentials are required only when creating the first row in an empty database.
2. With PostgreSQL configured, startup no longer migrates or schedules writes from the local JSON snapshot before the authoritative PostgreSQL state is loaded. This avoids a delayed local migration timer racing database initialization.
3. Added `refreshPostgresIfChanged()` so API requests refresh an instance's in-memory state when another instance has committed a newer version. A version bump is emitted so connected browser clients can sync.
4. On optimistic concurrency conflict, the stale instance reloads the committed PostgreSQL row and rejects the stale write with HTTP 409 instead of repeatedly retrying an obsolete snapshot or returning a generic persistence error.
5. Added JavaScript syntax checks and dedicated PostgreSQL adapter/startup contract tests.
6. Added architecture and maintenance documentation with current boundaries and known legacy constraints.

## Architecture status and remaining work

- Backend is separated into routes, services, middleware, database and utility layers.
- Frontend templates are separated by feature under `frontend/pages/` and loaded through a documented classic-script order.
- The app is **not yet fully converted to ES modules**: inline HTML handlers still depend on global functions and `frontend/runtime/legacy-runtime.js` remains approximately 463 KB. Homepage and attendance modules are also large. Converting these safely requires incremental extraction and browser regression tests, not a mechanical script rewrite.
- The frontend test is a VM-based smoke test, not Playwright/Cypress visual automation.
- Scheduled JSON backups are stored on the web service filesystem and are ephemeral on Render Free. PostgreSQL is the primary data store, but backups must be exported off-platform for production recovery.
- Render Free PostgreSQL expires; this package does not remove that platform limitation.

## Deployment checklist

1. Export a current JSON backup before replacing the deployed source.
2. Confirm the PostgreSQL database contains the imported row before deploying the service.
3. Set `DATABASE_URL` to Render's Internal Database URL on the Web Service.
4. Keep all four bootstrap passwords configured only if the database is empty and needs first-run seeding.
5. Deploy, verify startup log, login, POS, KDS, QR order, reservations and homepage settings.
6. Change data from two devices and confirm the second device receives the updated state; exercise a simultaneous edit to verify conflict handling.
7. Restart/redeploy and verify data remains in PostgreSQL.
8. Configure off-platform backups and a plan before the Render Free Postgres expiry date.
