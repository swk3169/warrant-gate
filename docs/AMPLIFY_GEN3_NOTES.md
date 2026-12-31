# Amplify Gen 3 notes (what is deployed vs. what is simulated here)

This repository is the **local MVP**. It already contains everything the backend needs as plain
SQL, and a browser simulator that mirrors it. The table below is the map from "what exists now"
to "what the AWS build session will stand up".

| Concern | Now (local) | Deployed (AWS Amplify Gen 3) |
|---|---|---|
| Gate logic | `frontend/gate-engine.js` (LocalBackend) | `public.evaluate_action()` in PostgreSQL via Data API RPC |
| Hash chain | `ledgerHash()` + pure-JS SHA-256 | `public.ledger_hash()` + Postgres `sha256()` |
| Revoke | `revokeWarrant()` | `public.revoke_warrant()` |
| Verify | `verifyChain()` | `public.verify_chain()` |
| Reset demo | `seedDemoState()` | `public.reset_demo_workspace()` |
| RLS | not applicable (single in-browser demo state) | `sql/schema.sql` policies: anon = demo rows, authenticated = demo + own |
| Auth | none (no sign-in needed for the demo) | Amplify Gen 3 email + password; "Create workspace" after first sign-in |
| Tables | JS objects | `workspaces`, `warrants`, `ledger_entries` (same columns/names) |
| API key | none | publishable key only (public). Cannot write `ledger_entries` |
| Hosting | `python3 -m http.server --directory frontend` | Amplify Hosting, `amplify.yml` publishes `frontend/` |

## Gen 3 vs Gen 2 in one paragraph

- **Gen 3** is the current AWS Amplify backend: `amplify.jsonc`, `aws amplifygen3` CLI, a managed
  PostgreSQL database per backend branch, SQL migrations in `migrations/`, RLS, `SECURITY DEFINER`
  RPCs exposed through a PostgREST-compatible Data API, and managed auth. This project is written
  against that model (the schema is a single migration file).
- **Gen 2** (the older TypeScript-defined `defineBackend` with AppSync/GraphQL) would need a
  GraphQL schema + resolvers instead of our Postgres functions; the gate would stop being a single
  transactional SQL function. Gen 3 is the intended target; Gen 2 is not used.

## Migration checklist for the AWS session

1. `aws amplifygen3 local init --type fullstack` → creates `amplify.jsonc`, `migrations/`, client SDK.
2. Create `migrations/<timestamp>_warrant_gate.sql` = `sql/schema.sql` **without** the local-only
   parts (Amplify already provides roles `anon` / `authenticated` and `auth.uid()`; do not run
   `sql/local_harness.sql`).
3. Append `sql/seed.sql` (demo workspace + warrants + three opening receipts) as reference data,
   or run it once through `aws amplifygen3 db query --env preview`.
4. `aws amplifygen3 deploy` (preview) → `aws amplifygen3 db lint --env preview --level info
   --fail-on error --psql "$(command -v psql)"` → fix any lint errors.
5. Smoke-test the RPCs on preview: ALLOW, OVER_PER_ACTION_CAP, WARRANT_REVOKED, OVER_DAILY_CAP,
   verify_chain (true), tamper one row → verify_chain (false, first_bad_receipt), reset_demo_workspace,
   anon direct INSERT into `ledger_entries` → permission denied (capture this as the "aha" evidence).
6. Switch `frontend/api.js` → `AmplifyBackend` using `.env.example` values (Data API URL +
   publishable key); set the mode badge accordingly.
7. `aws amplifygen3 deploy --env production` → public URL; verify it opens **without sign-in**.
8. Keep the Basic (free) plan; visit every 2 days during judging (Basic pauses a backend after
   7 idle days); monthly BCU resets at the start of the UTC month.
