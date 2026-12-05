# Project structure and maintenance rules

## Current architecture

This repository is a full-stack Node.js application. The backend uses CommonJS modules and the browser currently uses ordered classic scripts to preserve the existing inline event handlers and global state. Do not describe the browser as fully migrated to ES modules yet.

```text
QLNH-fix/
├── server.js                    # HTTP composition root / graceful shutdown
├── src/
│   ├── config.js                # environment and runtime configuration
│   ├── db/                      # persistence adapter, schema bootstrap, backup
│   ├── middleware/              # HTTP security, CORS, compression, static files
│   ├── routes/                  # API and health route composition
│   ├── services/                # auth, orders, reservations, homepage, state, SSE, email
│   ├── utils/                   # shared pure helpers
│   ├── logger.js
│   └── metrics.js
├── frontend/
│   ├── pages/                   # feature-owned screen templates and handlers
│   ├── runtime/                 # shared legacy state, helpers and compatibility layer
│   ├── registry.js              # screen registry
│   └── entry.js                 # application boot entry point
├── public/
│   ├── index.html               # shell and ordered script loading
│   └── assets/                  # CSS and local vendor assets
├── scripts/                     # migration, vendor and validation scripts
├── test/                         # backend, frontend and persistence tests
└── data/                         # documentation only; runtime data is not committed
```

## Frontend boundaries

Each feature should own its markup and event handlers in `frontend/pages/<feature>/index.js`. Current screen modules include POS, KDS, waiter, menu, tables, QR order, QR administration, reservations, attendance/staff, settings, reports, dashboard and homepage.

`frontend/runtime/legacy-runtime.js` is still a compatibility module (about 463 KB in this release). The homepage and attendance feature files are also comparatively large. This is a known remaining refactor area, not a claim that every function has already been split into small modules. The current classic-script order is intentional because inline handlers depend on globals. The next safe migration is to extract cohesive sub-features behind stable public functions, one group at a time, with browser regression coverage before changing script loading to ES modules.

Do not change `id`, `class`, global handler names, API paths or state shape as part of a file-only extraction. Keep `public/assets/css/legacy.css` unchanged unless the task explicitly includes a UI change.

## Backend boundaries

- Routes parse HTTP input, call services and serialize responses.
- Services own business rules and permissions.
- `src/db/database.js` owns persistence and version control; callers must await `db.flush()` before acknowledging a successful write in PostgreSQL mode.
- Middleware owns transport concerns only.
- Utilities must remain independent of HTTP route details where practical.

Avoid adding new business logic directly to `server.js` or the browser boot entry.

## Persistence rules

- With `DATABASE_URL`, PostgreSQL is authoritative. `data.json` is only a one-time migration/recovery source.
- Every write uses the stored version as an optimistic concurrency guard.
- A stale instance must reload the committed row and reject the conflicting write; never blindly retry a stale snapshot over newer data.
- Do not store credentials, `.env`, sessions or real customer data in Git.
- Render Free Postgres has an expiry; schedule off-platform exports and upgrade before expiry for production use.

## Commands

```bash
npm start
npm run dev
npm run check:syntax
npm run test:backend
npm run test:frontend
npm run test:postgres-adapter
npm test
```

The current test suite includes Node HTTP integration tests, VM-based frontend smoke tests and a deterministic fake-PostgreSQL adapter contract test. It does not replace a live PostgreSQL integration test or visual browser testing against a deployed Render instance.
