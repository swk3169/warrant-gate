# Warrant — build journal (2026-12-31 KST)

Time-ordered record of the AWS build session. Every line is from the actual session; commands are in
`docs/evidence/` where a full log exists.

| Time (KST) | Kind | What happened | Command / file |
|---|---|---|---|
| 15:47 | evidence | Local MVP finished: SQL 19/19, Python 12/12, UI 29/29 on PGlite + headless Chromium | `docs/TEST_LOG.md` |
| 15:53 | evidence | AWS CLI 2.44.11 + Node 24.24.0 checked; Agent Toolkit `aws-amplify` skill v3 installed | `01-aws-version.txt`, `02-skill-install.txt`, `03-skill-installed.txt` |
| 16:20 | cost | AWS account [REDACTED_ACCOUNT_ID] "New Project" (ap-southeast-2), Free plan: $100 credits, $0 due, no card | `04-aws-console-status.png` |
| 16:27 | evidence | IAM user `warrant-cli`, `aws sts get-caller-identity`, amplifygen3 quotas (5 apps, 1 backend, 2 envs) | `05-aws-sts-identity.txt`, `06-amplify-gen3-quotas.txt` |
| 16:30 | decision | Read the `aws-amplify` skill's Gen 3 references first (getting-started, backend-start, migrations, grants/RLS, endpoint, deploy). Chose Gen 3 with a managed Postgres backend + static ES-module frontend (no framework adapter, no npm dependency in the browser) | `.claude/skills/aws-amplify/references/*` |
| 16:30 | scaffold | `aws amplifygen3 local init --type fullstack --app warrant-gate --skip-install` → `amplify.jsonc`, `migrations/`, `.secrets/`; `deploy.install` set to `true`, `deploy.build` = `node scripts/build_site.mjs`, output `dist/` | `amplify.jsonc` |
| 16:31 | migration | One migration written from `sql/schema.sql` + `sql/seed.sql` + demo-only `simulate_tamper_demo()` (seed lives in the migration because `deploy` never runs `seed.sql`) | `migrations/20261231073051_...sql` |
| 16:31 | test | Applied the migration file on PGlite: seed intact → tamper → R-000001 broken → reset → 4 scenarios → revoke → anon INSERT denied → 12/12 | `tests/test_migration.mjs` |
| 16:31 | decision | Data API called with plain `fetch` (no SDK bundle): `/rest/rpc/<fn>` + `apikey` header. `AmplifyBackend` keeps a snapshot so the UI renders synchronously; `createBackend()` picks Amplify vs simulator from `window.WARRANT_CONFIG` | `frontend/api.js`, `frontend/app.js` |
| 16:32 | deploy | `aws amplifygen3 create --name warrant-gate --yes` → app + IAM roles, environments preview/production | `07-amplify-deploy.txt` |
| 16:33 | deploy | `aws amplifygen3 deploy --no-wait` → deployment `bnrncne1et` (preview); backend READY in seconds, deployment QUEUED while the database was created | `07-amplify-deploy.txt` |
| 16:34 | deploy | `bnrncne1et` SUCCEEDED (~80s): migration applied, auth config sent, env vars injected (`AMPLIFY_BACKEND_URL`, `AMPLIFY_BACKEND_PUBLISHABLE_KEY`) | `07-amplify-deploy.txt` |
| 16:34 | evidence | Preview URL https://preview-6h7c--warrant-gate.amplify.app 200; `config.js` shows the injected backend URL + publishable key (build-time injection worked) | `07-amplify-deploy.txt` |
| 16:35 | aha | Anon Data API smoke: 3 seed rows read through RLS; direct `POST /rest/ledger_entries` → `HTTP 401 · 42501 permission denied` | `10-live-api-verification.txt` |
| 16:35 | problem | `aws amplifygen3 db lint` / `db query` failed: psql to `*.db.amplify.app:5432` refused (sandbox allows only 22,43,80,443,465,587,993). Not a backend fault; RLS/grants verified via the Data API + PGlite instead | `11-db-lint-and-migrations.txt` |
| 16:36 | test | `tests/live_api_e2e.py` as anon on preview: 13/13 (ALLOW, cap, revoked, tool, revoke→revoked, verify 9, tamper R-000001, reset, verify 3, insert denied) | `10-live-api-verification.txt` |
| 16:36–16:38 | browser | Remote Chrome, no sign-in, preview URL: 4 scenarios, revoke → next call DENIED, Verify chain intact, Simulate tampering → TAMPER DETECTED at R-000001, Reset → 3 receipts. Screenshots | `14`–`16-preview-*.png` |
| 16:38 | decision | The `aws-amplify` skill requires the user's own go-ahead for `deploy -e production`; asked via the main agent with terms (same Basic plan, second env, $0) | — |
| 16:38 | go-ahead | User approved production deploy on the same Basic $0 terms | steering update |
| 16:38 | deploy | `aws amplifygen3 deploy -e production --no-wait` → `zdek9z2oc2`; SUCCEEDED in ~60s, migration applied, `AMPLIFY_APP_URL=https://warrant-gate.amplify.app`, backend https://warrant-gate.backend.amplify.app | `07-amplify-deploy.txt` |
| 16:40 | test | Production Data API E2E as anon: 13/13 | `10-live-api-verification.txt` |
| 16:40–16:42 | browser | Production URL https://warrant-gate.amplify.app in remote Chrome, no sign-in: LIVE badge, 4 scenarios, revoke → DENIED, Verify chain (9), tamper → TAMPER DETECTED R-000001, reset → Verify chain intact (3) | `08`, `09`, `12-live-*.png` |
| 16:42 | cost | `aws ce get-cost-and-usage` → $0.00; Free plan credits $100, due $0; backend usage 0.0 BCU-hours | `13-aws-cost-free-plan.txt` |
| 16:43 | fix | COO feedback: label the demo data as synthetic (`sample/synthetic`) and say the hash chain is tamper-evident, not immutable — applied to the UI copy, README and article | `frontend/index.html`, `frontend/app.js`, `README.md` |
| 16:44 | deploy | Redeploy preview after the wording fix → `b04botaveg` SUCCEEDED (migration skipped: unchanged checksum) | `07-amplify-deploy.txt` |
| 16:45 | deploy | Redeploy production → `z8qdzhkqjt` SUCCEEDED; live HTML now shows `Sample workspace · synthetic` and `tamper-evident, not immutable` | `07-amplify-deploy.txt` |
| 16:46–16:47 | browser | Final production browser loop on the redeployed site (new wording): 4 scenarios, revoke → DENIED, Verify chain 9, tamper → TAMPER DETECTED R-000001, reset → Verify chain 3. Screenshots 08/09/12 retaken on the final build | `08`, `09`, `12-live-*.png` |
| 16:48 | evidence | Secret scan (`.env`, keys, tokens = 0), commit, `git push origin main` to the **private** repo swk3169/warrant-gate | git log |
