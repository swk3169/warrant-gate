# Amplify Gen 3 notes — what is deployed, and how it maps to the local MVP

**Deployed 2026-12-31 on AWS Amplify Gen 3** (`ap-southeast-2`, account [REDACTED_ACCOUNT_ID], Free plan /
Basic $0/month). The app is `warrant-gate`:

| Environment | Site URL | Backend (Data API) URL | Deployment |
|---|---|---|---|
| production | https://warrant-gate.amplify.app | https://warrant-gate.backend.amplify.app | `z8qdzhkqjt` (first: `zdek9z2oc2`) |
| preview | https://preview-6h7c--warrant-gate.amplify.app | https://source-upload-bd27e3--warrant-gate.backend.amplify.app | `b04botaveg` (first: `bnrncne1et`) |

| Concern | Local (this repo, offline) | Deployed (AWS Amplify Gen 3) |
|---|---|---|
| Gate logic | `frontend/gate-engine.js` (LocalBackend) | `public.evaluate_action()` — PostgreSQL `SECURITY DEFINER`, called as an RPC: `POST <backend>/rest/rpc/evaluate_action` |
| Hash chain | `ledgerHash()` + pure-JS SHA-256 | `public.ledger_hash()` + Postgres `sha256()` |
| Revoke | `revokeWarrant()` | `POST /rest/rpc/revoke_warrant` |
| Verify | `verifyChain()` | `POST /rest/rpc/verify_chain` |
| Tamper simulation | `tamperLedger()` (edits the in-memory row) | `POST /rest/rpc/simulate_tamper_demo` — demo-only function that edits one row inside the public `is_demo` workspace |
| Reset demo | `seedDemoState()` | `POST /rest/rpc/reset_demo_workspace` |
| Reads | in-memory | `GET /rest/warrants`, `GET /rest/ledger_entries`, `GET /rest/workspaces?is_demo=eq.true` under RLS |
| RLS | n/a | anon sees only `is_demo` rows; authenticated sees demo + own rows |
| Auth | none | Amplify Gen 3 email + password sign-in is enabled in `backend.auth` (no sign-in UI in this build; owner-only writes are policy-only) |
| Tables | JS objects | `workspaces`, `warrants`, `ledger_entries` |
| API key | none | publishable key only (public; injected into `dist/config.js` at build). `anon` has no INSERT/UPDATE/DELETE grant on `ledger_entries` |
| Hosting | `python3 -m http.server --directory frontend` | Amplify Gen 3 site built by `node scripts/build_site.mjs` (copies `frontend/` to `dist/` and writes `dist/config.js` from `AMPLIFY_BACKEND_URL` + `AMPLIFY_BACKEND_PUBLISHABLE_KEY`) |

## How it was deployed

```bash
aws amplifygen3 local init --type fullstack --app warrant-gate --skip-install
# amplify.jsonc: deploy.build = node scripts/build_site.mjs, output_directory = dist
aws amplifygen3 create --name warrant-gate --yes
aws amplifygen3 deploy --no-wait               # preview  → bnrncne1et
aws amplifygen3 deploy -e production --no-wait # production → zdek9z2oc2 (after the user's go-ahead)
```

One migration is applied by both deployments:
`migrations/20261231073051_warrant_gate_schema_seed_and_demo_tamper.sql` = `sql/schema.sql` +
`sql/seed.sql` (without the local harness and transaction wrappers) + `simulate_tamper_demo()`.
`deploy` never runs `seed.sql`, so the demo workspace is inserted by the migration itself.

## Verification (see docs/TEST_LOG.md and docs/evidence/)

- Live browser (no sign-in) on production and preview: 4 scenarios, revoke → next call DENIED,
  Verify chain (intact, 9 receipts), Simulate tampering (TAMPER DETECTED at R-000001,
  ENTRY_HASH_MISMATCH), Reset (3 receipts), Verify chain intact again.
- Live Data API as `anon` (`tests/live_api_e2e.py`, 13/13 on preview and production); a direct
  `POST /rest/ledger_entries` answers `HTTP 401 · 42501 permission denied`.
- `tests/test_migration.mjs` applies the deployed migration file on PGlite and runs the same loop.
- **Not verified from the build sandbox:** `aws amplifygen3 db lint` / `db query` (they open psql to
  `*.db.amplify.app:5432`; the sandbox allows outbound TCP only on 22,43,80,443,465,587,993 — see
  `docs/evidence/11-db-lint-and-migrations.txt`). `migration list` confirms the migration is applied.

## Operational notes (Basic plan)

- A backend pauses after 7 idle days; monthly BCU limits reset at the start of the UTC month.
  The judging window is 2027-01-16 → 2027-02-13 KST: visit the live page every 2 days (the page's JS
  calls the Data API, which counts as use) and keep the CLI resume path
  (`aws amplifygen3 backend resume --app warrant-gate`) ready.
- Do not upgrade the plan; no card is on file. Measured cost after deploy: $0.00
  (`docs/evidence/13-aws-cost-free-plan.txt`).
