[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![AWS Amplify Gen 3](https://img.shields.io/badge/AWS-Amplify%20Gen%203-ff9900)](https://warrant-gate.amplify.app)
[![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-336791)](https://warrant-gate.amplify.app)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-warrant--gate.amplify.app-2563eb)](https://warrant-gate.amplify.app)

# Warrant

> **A prompt is a suggestion. A warrant is a gate.**

[![Open the live app](https://img.shields.io/badge/%E2%96%B6%20Open%20the%20live%20app-warrant--gate.amplify.app-2563eb?style=for-the-badge)](https://warrant-gate.amplify.app)

Warrant gives AI agents **written authority**: which tools an agent may call, how much it may spend
per action and per day, and until when. A PostgreSQL function — not the prompt, not a system
message — checks every request before it happens, and every decision, **allowed or denied**, is
written to a SHA-256 hash-chained ledger that anyone can verify.

- Category: **`#workplace-efficiency`** — AWS Amplify Your Ideas Competition
- Live app: **https://warrant-gate.amplify.app** — AWS Amplify Gen 3 (Basic plan, $0/month), no sign-in needed
- Backend: https://warrant-gate.backend.amplify.app (managed PostgreSQL 17 + RLS + Data API)
- Status: **deployed and verified live** — the gate, revocation, chain verification and tamper
  detection all run as PostgreSQL RPCs in the deployed Amplify Gen 3 backend. The <3-minute demo
  video and the Builder Center article are prepared for submission and will be linked here once
  published.

---

## Live screenshots

All screenshots below are from the **deployed production app** (https://warrant-gate.amplify.app),
captured in a browser with no sign-in. The `LIVE · AWS Amplify Gen 3 Postgres` badge in the header
means the page is calling the deployed Data API, not the in-browser simulator.

| Gate console — live, no sign-in | Allowed within the mandate (`ALLOW · OK`) |
|---|---|
| ![Live gate console](docs/evidence/25-live-gate-console-clean.png) | ![ALLOW verdict](docs/evidence/20-live-allow-ok.png) |
| **Denied — over the per-action cap** (`DENY · OVER_PER_ACTION_CAP`) | **Denied — revoked warrant** (`DENY · WARRANT_REVOKED`) |
| ![DENY over per-action cap](docs/evidence/17-live-deny-over-per-action-cap.png) | ![DENY warrant revoked](docs/evidence/18-live-deny-warrant-revoked.png) |
| **Warrants** — written authority per agent | **Ledger** — chain intact (live) |
| ![Live warrants page](docs/evidence/19-live-warrants.png) | ![Live ledger verified](docs/evidence/12-live-ledger-verified.png) |
| **Ledger** — tamper detected (`R-000001 · ENTRY_HASH_MISMATCH`) | **Dark theme** (same app, live) |
| ![Live ledger tampered](docs/evidence/09-live-ledger-tampered.png) | ![Live dark theme](docs/evidence/24-live-dark-theme.png) |

More: [6-receipt verified chain](docs/evidence/21-live-ledger-verified-6-receipts.png) ·
[tamper at 6 receipts](docs/evidence/22-live-ledger-tampered.png) ·
[verified after reset](docs/evidence/23-live-ledger-verified-after-reset.png) ·
[mobile 390 px](docs/screenshots/07-mobile.png) (local simulator screenshot).

The `docs/evidence/17`–`25` captures come from one live session on 2026-12-31 (receipt numbers
follow that session's sequence: `R-000004` denied over cap, `R-000005` denied revoked, `R-000006`
allowed). The sample workspace was reset to its 3 opening receipts afterwards.

---

## The problem

An AI agent with a refund button and a prompt that says "never refund more than $100" is one
prompt injection, one hallucinated retry, or one "pay it in two halves" away from breaking that rule.
Worse: when it does, nobody can say which agent had which authority, or show what was refused.

I run a company with four AI agents and one human (me). Every task was either *approve each step by
hand* or *trust the agent completely*. There was delegation, but no limits, expiry, or revocation
that the model cannot argue with.

Warrant is the missing layer: **capability is not authority.**

## What it does

| Piece | What it is |
|---|---|
| **Warrant** | One sentence of authority: agent, allowed tools, per-action cap, per-day cap, expiry. |
| **Gate** (`evaluate_action`) | Postgres `SECURITY DEFINER` RPC. Checks rules in a fixed order and records the decision **in the same transaction**. |
| **Ledger** (`ledger_entries`) | Append-only by grant. Every receipt's hash covers the previous hash, so editing one row breaks the chain at that receipt. |
| **Revoke** (`revoke_warrant`) | One click. Adds a control entry, and the very next call is `DENY — WARRANT_REVOKED`. |
| **Verify chain** (`verify_chain`) | Recomputes the whole chain from `GENESIS` and names the first broken receipt. |
| **Demo workspace** | Public, no sign-in: three sample warrants, four scenarios in one click, tamper simulation, reset. |

### Reason codes

| Code | Meaning |
|---|---|
| `OK` | Within the warrant → `ALLOW` |
| `WARRANT_REVOKED` | Owner revoked the warrant |
| `WARRANT_EXPIRED` | Past `expires_at` |
| `TOOL_NOT_GRANTED` | Tool is not in `allowed_tools` |
| `INVALID_AMOUNT` | Amount missing or negative |
| `OVER_PER_ACTION_CAP` | Amount > per-action cap |
| `OVER_DAILY_CAP` | Today's allowed spend + this amount > daily cap |
| `UNKNOWN_WARRANT` | No such warrant (nothing recorded) |
| `NOT_YOURS` | Warrant belongs to a workspace you cannot see (nothing recorded) |
| `REVOKED_BY_OWNER` / `WARRANT_EDITED` / `CREATED_BY_OWNER` | Control entries recorded in the ledger as `ALLOW` with tool `warrant.*` |

The gate checks in this order — the first rule that fails sets the reason code:

```
WARRANT_REVOKED → WARRANT_EXPIRED → TOOL_NOT_GRANTED → INVALID_AMOUNT
→ OVER_PER_ACTION_CAP → OVER_DAILY_CAP → OK
```

## Core invariants

These are the properties the code and tests are built around — and their limits.

- **ALLOW is a receipt.** Every allowed call writes a ledger row in the same transaction as the
  decision, with the next receipt number for that workspace (`R-0000NN`) and a hash chained to the
  previous row. An approval cannot exist without its receipt.
- **DENY is a receipt too.** A refusal is recorded with the same care as an approval, with exactly
  one reason code from the fixed order above. Refusals are evidence of what the agent was *not*
  allowed to do.
- **REVOKE is immediate and recorded.** `revoke_warrant` writes a control entry
  (`REVOKED_BY_OWNER`, tool `warrant.revoke`) and the very next gate call is
  `DENY · WARRANT_REVOKED`, whatever the model's prompt says.
- **VERIFY CHAIN recomputes from `GENESIS`.** `verify_chain()` re-hashes every receipt with
  `ledger_hash()` and stops at the first row whose hash or `prev_hash` no longer matches, naming the
  receipt and the failure (`ENTRY_HASH_MISMATCH` / `PREV_HASH_MISMATCH`).
- **Tamper-evident, not immutable.** Someone with direct table access can change a row; the chain
  does not make that physically impossible and does not undo it. It makes the change *detectable* at
  that receipt on the next verification. `reset_demo_workspace()` rebuilds the public sample
  workspace.
- **No client writes to the ledger.** `anon` and `authenticated` hold `SELECT` only on
  `ledger_entries`; the only writer is the `SECURITY DEFINER` gate (and `revoke_warrant` /
  `reset_demo_workspace` for control entries). The one demo-only exception is
  `simulate_tamper_demo()`, which edits a single row exclusively inside the public `is_demo`
  workspace so a visitor can watch the chain catch it.
- **Synthetic data only.** The sample workspace (`sample/synthetic`) is invented — agents,
  customers and companies are fictional and no real person or company is represented.
- **The public sample workspace is shared.** Anyone can ask the gate, revoke one of the three sample
  warrants, tamper with the sample ledger or reset it. That is the point of a no-login demo; private
  workspaces (owned by an `auth.uid()`) are governed by the same RLS policies with owner-only access.

## Try it in 30 seconds (no account, no install)

**Live (nothing to install):** open **https://warrant-gate.amplify.app** — the page runs against the
deployed Amplify Gen 3 backend and shows a green `LIVE · AWS Amplify Gen 3 Postgres` badge.

**Local simulator (offline):**

```bash
python3 -m http.server 4173 --directory frontend
# open http://localhost:4173
```

The page is plain HTML + ES modules with zero dependencies. It runs a **LocalBackend** in the
browser whose gate is a line-for-line mirror of `sql/schema.sql` (`frontend/gate-engine.js`), so the
demo works with no network and no AWS account. Click the four scenario buttons:

1. **Allowed within the mandate** → `✓ ALLOWED · OK · R-000004`
2. **Over the per-action cap** → `⛔ DENIED · OVER_PER_ACTION_CAP · R-000005`
3. **Revoked mid-flight** → `⛔ DENIED · WARRANT_REVOKED`
4. **Tool not on the warrant** → `⛔ DENIED · TOOL_NOT_GRANTED`

Then open **Ledger → Verify chain** (green: chain intact), **Simulate tampering** (red: first broken
receipt), **Reset sample workspace** (back to 3 receipts). On **Warrants** you can revoke a warrant,
issue a new one, or edit one and watch the next gate call change.

## Architecture

```mermaid
flowchart TD
    B["Browser — static ES modules (no build step)<br/>Gate console · Warrants · Ledger"]
    B --> API["api.js"]
    API -->|"local dev (no config.js)"| LB["LocalBackend<br/>gate-engine.js — in-browser mirror"]
    API -->|"deployed"| AB["AmplifyBackend<br/>fetch → Amplify Data API"]
    AB -->|"publishable key → role anon<br/>or JWT → authenticated"| DAPI["Amplify Gen 3 Data API<br/>(PostgREST-compatible RPCs)"]
    DAPI --> PG["PostgreSQL 17 — public.evaluate_action() [SECURITY DEFINER]"]
    PG --> V["visibility: demo workspace, or owner_id = auth.uid()"]
    PG --> L["pg_advisory_xact_lock(workspace)<br/>serialise ledger writes"]
    PG --> R["rules: revoked → expired → tool → amount → per-action → daily"]
    PG --> H["ledger_hash(prev | receipt | … | occurred_at) — SHA-256 chain"]
    PG --> I["INSERT ledger_entries (ALLOW and DENY)<br/>+ return decision"]
    DAPI --> RD["reads: workspaces / warrants / ledger_entries (RLS)<br/>anon: is_demo rows only · authenticated: is_demo + own<br/>no INSERT/UPDATE/DELETE grant on ledger_entries"]
```

Plain-text version of the same picture:

```
 Browser (frontend/ — static ES modules, no build step)
   │
   ├─ Gate console · Warrants · Ledger
   │
   └─ api.js ──► LocalBackend      (this repo: gate runs in the browser, same rules)
             └─► AmplifyBackend    (deployed: Amplify Gen 3 Postgres RPCs)
                       │  anon (publishable key) / authenticated (JWT)
                       ▼
              Amplify Data API  (PostgREST-compatible)
                       │
                       ▼
        PostgreSQL 17 — public.evaluate_action()   [SECURITY DEFINER]
          ├─ visibility: demo workspace, or owner_id = auth.uid()
          ├─ pg_advisory_xact_lock(workspace)        ← serialise ledger writes
          ├─ rules: revoked → expired → tool → amount → per-action → daily
          ├─ ledger_hash(prev | receipt | … | occurred_at)   ← SHA-256 chain
          └─ INSERT ledger_entries  (ALLOW **and** DENY)  + return decision
                       │
        reads: workspaces / warrants / ledger_entries   (RLS)
          ├─ anon: is_demo rows only
          └─ authenticated: is_demo + own workspaces
        no INSERT/UPDATE/DELETE grant on ledger_entries for anon/authenticated
```

### Why the gate lives in the database

- **One transaction.** A decision cannot exist without its receipt (and vice versa).
- **The model cannot reach it.** Prompt injection changes text; it cannot change a `WHERE` clause.
- **Refusals are evidence.** A denied request is still a receipt with a reason code.
- **The public key is harmless.** The publishable key can ask the gate and read demo rows. It
  cannot write the ledger — there is no grant, only the `SECURITY DEFINER` function writes.

### Hash chain

```
entry_hash = sha256(
  prev_hash | receipt_no | warrant_id | tool | amount_cents
  | counterparty | decision | reason_code | occurred_at
)
occurred_at = YYYY-MM-DDTHH:MM:SS.ffffffZ (UTC)   -- same to_char() on write and verify
```

The first entry chains from `GENESIS`. `public.ledger_hash()` is the single formula used by
`evaluate_action`, `revoke_warrant`, and `verify_chain`; `tests/verify_logic.py` and
`frontend/gate-engine.js` implement the same formula independently and are tested against it.

### Data model (`sql/schema.sql`)

- `workspaces` — tenant; exactly one row with `is_demo = true` (unique partial index)
- `warrants` — `agent_name`, `purpose`, `allowed_tools text[]`, `per_action_cap_cents`,
  `per_day_cap_cents`, `expires_at`, `status` (`active` | `revoked`), `granted_by`, `revoked_at`
- `ledger_entries` — `decision` (`ALLOW` | `DENY`), `reason_code`, `payload jsonb`, `receipt_no`,
  `occurred_at`, `prev_hash`, `entry_hash`, unique `(workspace_id, receipt_no)`

## Verification

Every number below is from a run recorded in [`docs/TEST_LOG.md`](docs/TEST_LOG.md) and
`docs/evidence/` (2026-12-31 KST).

| Check | Result | Where |
|---|---|---|
| SQL gate suite on a real PostgreSQL engine (PGlite 0.6.4 / PostgreSQL 19.0 WASM): T0–T13 — ALLOW, DENY (cap, tool, amount, daily), revoke → DENY, expired, verify, tamper detect, anon write denied, reset, RLS isolation | **19/19 assertions** | `npm run test:sql` · `sql/test_gate.sql` |
| Deployed migration file itself (`migrations/20261231073051_…sql`) on PGlite: seed → tamper → verify breaks at R-000001 → reset → 4 scenarios → revoke → anon INSERT denied | **12/12 checks** (`MIGRATION TEST PASSED`) | `npm run test:migration` · `docs/TEST_LOG.md` |
| Pure-Python reference verifier — same rules and hash chain, no dependencies | **12/12 checks** | `python3 tests/verify_logic.py` |
| Headless browser UI test (Chromium): scenarios, verdicts, revoke, verify, tamper alert, reset, new/edit warrant, CSV, mobile 390 px, no page errors | **29/29 checks** | `node tests/ui_test.mjs` · `docs/screenshots/` |
| Live Data API E2E against the deployed Amplify Gen 3 backend (as `anon`), preview **and** production: full loop, verify, tamper, reset | **13/13 checks** on each | `tests/live_api_e2e.py` · `docs/evidence/10-live-api-verification.txt` |
| `anon` direct `POST /rest/ledger_entries` (bypassing the gate) | **HTTP 401 · 42501 permission denied** | `docs/evidence/10-live-api-verification.txt` |
| Live browser E2E on https://warrant-gate.amplify.app (no sign-in): 4 scenarios, revoke → next call DENIED, Verify chain → intact, Simulate tampering → TAMPER DETECTED at R-000001 `ENTRY_HASH_MISMATCH`, Reset → 3 receipts intact | **10/10 PASS** | `docs/evidence/08`, `09`, `12`, `17`–`25` |
| Measured cost after deploy | **$0.00** (AWS Cost Explorer unblended cost; Free plan credits $100.00, due $0.00; backend usage 0.0 BCU-hours) | `docs/evidence/13-aws-cost-free-plan.txt` |

Commands that produced the rows above:

```bash
npm install && npm run test:logic && npm run test:sql && npm run test:migration
# headless UI (needs Playwright installed separately):
npm i -D playwright && npx playwright install chromium && node tests/ui_test.mjs
# live Data API E2E against the deployment:
AMPLIFY_BACKEND_URL=https://warrant-gate.backend.amplify.app \
AMPLIFY_BACKEND_PUBLISHABLE_KEY=... python3 tests/live_api_e2e.py
```

Not verified from this sandbox: `aws amplifygen3 db lint` / `db query` (they open psql to
`*.db.amplify.app:5432`, which this environment blocks; see `11-db-lint-and-migrations.txt`).
RLS and grants were checked through the Data API and by `tests/test_migration.mjs` on PGlite instead.

### SQL files

| File | Purpose |
|---|---|
| `migrations/20261231073051_warrant_gate_schema_seed_and_demo_tamper.sql` | The deployed migration: `sql/schema.sql` + `sql/seed.sql` + `simulate_tamper_demo()` (what `aws amplifygen3 deploy` applies) |
| `sql/schema.sql` | Tables, `ledger_hash`, `evaluate_action`, `revoke_warrant`, `verify_chain`, `reset_demo_workspace`, RLS policies, grants |
| `sql/seed.sql` | Demo workspace, 3 warrants, 3 opening receipts |
| `sql/test_gate.sql` | The T0–T13 test suite (pure SQL, one transaction, ends in `ROLLBACK`) |
| `sql/local_harness.sql` | **Local only:** emulates `anon`/`authenticated` roles and `auth.uid()` for plain PostgreSQL/PGlite |
| `sql/tamper.sql` | Manual tamper demo: edits one ledger row so `verify_chain` catches it |

Run the SQL suite with psql too (any PostgreSQL 14+):

```bash
psql "$DATABASE_URL" -f sql/local_harness.sql -f sql/schema.sql -f sql/seed.sql -f sql/test_gate.sql
```

## Ledger guarantees (what it is — and what it is not)

- **Tamper-evident, not immutable.** Every receipt's hash covers the previous hash and the full
  decision, and `verify_chain()` recomputes the whole chain from `GENESIS`. If a row is edited directly
  in the table (by a DBA, a compromised admin or the demo's *Simulate tampering* button), the next
  verification fails at that receipt. That is evidence of tampering — it does not make the row
  physically impossible to change, and it cannot undo the edit; `reset_demo_workspace()` rebuilds the
  public sample workspace.
- **No client write access to the ledger.** `anon` and `authenticated` have `SELECT` only on
  `ledger_entries`; every receipt is written by the `SECURITY DEFINER` gate in the same transaction
  as the decision. (The one demo-only exception is `simulate_tamper_demo()`, which edits a single row
  exclusively inside the public `is_demo` workspace so a visitor can watch the chain catch it.)
- **The public sample workspace is shared.** Anyone can ask the gate, revoke one of the three sample
  warrants, tamper with the sample ledger or reset it. That is the point of a no-login demo; private
  workspaces (owned by an `auth.uid()`) are governed by the same RLS policies with owner-only access.

## Deploy (Amplify Gen 3)

Deployed with the AWS CLI `aws amplifygen3` (Gen 3) and the **`aws-amplify` skill from the AWS Agent
Toolkit** (v3). The app is live in `ap-southeast-2` on the AWS Free plan / Amplify **Basic ($0/month)**:

| Environment | Site URL | Backend URL |
|---|---|---|
| production | https://warrant-gate.amplify.app | https://warrant-gate.backend.amplify.app |
| preview | https://preview-6h7c--warrant-gate.amplify.app | https://source-upload-bd27e3--warrant-gate.backend.amplify.app |

What is in the repo for the deployment:

- `amplify.jsonc` — Gen 3 app config (`name`, `deploy`, `backend.auth`). Build: `node scripts/build_site.mjs`;
  output: `dist/`.
- `migrations/20261231073051_warrant_gate_schema_seed_and_demo_tamper.sql` — the single migration
  `deploy` applies: tables, `ledger_hash`, `evaluate_action`, `revoke_warrant`, `verify_chain`,
  `reset_demo_workspace`, `simulate_tamper_demo`, RLS policies, grants and the demo seed
  (deploy never runs `seed.sql`, so reference data lives in the migration).
- `scripts/build_site.mjs` — copies `frontend/` to `dist/` and writes `dist/config.js` from the
  deployment's `AMPLIFY_BACKEND_URL` and `AMPLIFY_BACKEND_PUBLISHABLE_KEY` (both public values
  injected by the build service). No secret is stored or committed.
- `frontend/api.js` — `AmplifyBackend`: plain `fetch` against the Data API (`/rest/rpc/<fn>` with
  `apikey` = publishable key → role `anon`); when `config.js` is absent (local dev) the same UI uses
  `LocalBackend` (the in-browser mirror of the SQL).

Reproduce:

```bash
# AWS CLI v2 ≥ 2.43 with the Gen 3 commands, and the aws-amplify skill
aws --version
aws agent-toolkit add-skill --skill-name aws-amplify

# 1. Create the app + config
aws amplifygen3 local init --type fullstack --app warrant-gate --skip-install
aws amplifygen3 create --name warrant-gate --yes

# 2. Deploy (migrations applied, site built, backend wired)
aws amplifygen3 deploy                       # preview
aws amplifygen3 deploy -e production         # https://warrant-gate.amplify.app

# 3. Verify
curl -sI https://warrant-gate.amplify.app/ | head -1
AMPLIFY_BACKEND_URL=https://warrant-gate.backend.amplify.app \
AMPLIFY_BACKEND_PUBLISHABLE_KEY=... python3 tests/live_api_e2e.py
```

`amplify.yml` is kept from the earlier Amplify Hosting (Gen 1/2) research and is not used by Gen 3;
the Gen 3 deploy reads `amplify.jsonc`.

### Live verification (2026-12-31)

- Production + preview live in a real browser with no sign-in: `ALLOW · OK`, `DENY · OVER_PER_ACTION_CAP`,
  `DENY · WARRANT_REVOKED`, `DENY · TOOL_NOT_GRANTED`; revoke → next call `DENY · WARRANT_REVOKED`;
  `Verify chain` → `CHAIN INTACT · 9 receipts`; `Simulate tampering` → `TAMPER DETECTED · first broken
  receipt R-000001 · ENTRY_HASH_MISMATCH`; `Reset` → `CHAIN INTACT · 3 receipts`.
- As `anon` through the public Data API: the same loop passes (13/13 checks) and a direct
  `POST /rest/ledger_entries` is refused `HTTP 401 · 42501 permission denied`.
- Evidence: `docs/evidence/07-amplify-deploy.txt` (create + deploy + URLs), `08-live-gate-console.png`,
  `09-live-ledger-tampered.png`, `10-live-api-verification.txt`, `11-db-lint-and-migrations.txt`,
  `12-live-ledger-verified.png`, `13-aws-cost-free-plan.txt`, preview copies `14`–`16`, and the
  second live session `17`–`25`.

## Cost

| Item | Cost |
|---|---|
| Amplify Basic plan (free tier) | $0/month — 5 vCPU-hours compute, 1M CDN requests, 100 GB transfer, **100 BCU-hours per backend/month**, 2 GB DB storage; Basic has no overage billing (limits pause instead) |
| External paid services | **none** — no Bedrock, S3, or Polly is connected |
| Measured after deploy (2026-12-31) | AWS Cost Explorer unblended cost **$0.00**; Free plan credits $100.00, due $0.00; backend usage 0.0 BCU-hours |

Operational note: on the Basic plan a backend pauses after 7 days without use and monthly BCU
limits reset at the start of the UTC month; the production plan keeps a 2-day visit cadence during
judging (2027-01-16 → 2027-02-13 KST).

## Proof of the Amplify skill

The competition asks for proof that the AWS Agent Toolkit's Amplify skill was installed and used.
Everything below is real output from this build (2026-12-31 KST), captured in `docs/evidence/`:

- [x] [`docs/evidence/01-aws-version.txt`](docs/evidence/01-aws-version.txt) — `aws --version` (2.44.11) + `aws amplifygen3 help`
- [x] [`docs/evidence/02-skill-install.txt`](docs/evidence/02-skill-install.txt) — `aws agent-toolkit add-skill --skill-name aws-amplify` (v3)
- [x] [`docs/evidence/03-skill-installed.txt`](docs/evidence/03-skill-installed.txt) — `aws agent-toolkit list-installed-skills` (row: `aws-amplify`)
- [x] [`docs/evidence/04-aws-console-home.png`](docs/evidence/04-aws-console-home.png), [`04-aws-console-status.png`](docs/evidence/04-aws-console-status.png), [`04-aws-settings-project-active.png`](docs/evidence/04-aws-settings-project-active.png) — AWS account / Free plan / Budget & credits console screenshots
- [x] [`docs/evidence/05-aws-sts-identity.txt`](docs/evidence/05-aws-sts-identity.txt), [`06-amplify-gen3-quotas.txt`](docs/evidence/06-amplify-gen3-quotas.txt) — IAM identity and Gen 3 quotas
- [x] [`docs/evidence/05-build-journal.md`](docs/evidence/05-build-journal.md) — timestamped build journal (scaffold → migration → deploy → fixes)
- [x] [`docs/evidence/07-amplify-deploy.txt`](docs/evidence/07-amplify-deploy.txt) — `aws amplifygen3 create` + `deploy` (preview, production) output
- [x] [`docs/evidence/08-live-gate-console.png`](docs/evidence/08-live-gate-console.png), [`09-live-ledger-tampered.png`](docs/evidence/09-live-ledger-tampered.png), [`12-live-ledger-verified.png`](docs/evidence/12-live-ledger-verified.png) — live URL screenshots (first session); [`17`](docs/evidence/17-live-deny-over-per-action-cap.png)–[`25`](docs/evidence/25-live-gate-console-clean.png) — second live session
- [x] [`docs/evidence/10-live-api-verification.txt`](docs/evidence/10-live-api-verification.txt) — live Data API E2E as `anon` (13/13 checks, preview + production; 401/42501 on direct INSERT)
- [x] [`docs/evidence/11-db-lint-and-migrations.txt`](docs/evidence/11-db-lint-and-migrations.txt) — `migration list` + db lint attempt (blocked port noted)
- [x] [`docs/evidence/13-aws-cost-free-plan.txt`](docs/evidence/13-aws-cost-free-plan.txt) — `aws ce get-cost-and-usage` $0 and app status
- [x] **What this was built with:** the AWS Agent Toolkit's `aws-amplify` skill (Gen 3 references read before
  scaffolding) inside an AI coding agent session; the build session loaded the skill's `SKILL.md` and followed
  its Gen 3 workflow (`amplify.jsonc`, `migrations/`, `aws amplifygen3 deploy`, Data API RPCs, RLS/grants).

## What I deliberately did not build

- Multi-user workspaces, invitations, or roles beyond owner/anon
- Email notifications or Slack alerts
- Any LLM call — Warrant is the gate, not another agent
- Any personally identifying sample data (all names, customers, and companies are synthetic — `sample/synthetic`)
- A sign-in UI in this build: the public sample workspace needs no account, and issuing/editing a warrant
  is an owner action (`authenticated` only under RLS) — visitors can ask the gate, revoke and read

## Roadmap

Not built yet — listed so the boundary of this build is clear.

- **Second key for high-value tools.** A second approver for `pay_invoice` so large payments need
  two authorities (mentioned in the Builder Center article as what I would add first).
- **Sign-in UI in the deployed app.** The deployed build has no sign-in screen; the local simulator
  has the new/edit/revoke warrant UI. Amplify Gen 3 auth is configured, and the RLS policies for
  owner workspaces are already tested on PGlite (`T13a–c`).
- **Offline verifier for exported CSV.** `Export CSV` downloads the ledger; a standalone script
  that re-checks the hash chain from the CSV without the database would let an auditor verify outside
  Postgres.
- **Alerts on refusal spikes.** Today a denied call is a receipt only; no notification when an agent
  starts hitting `DENY` repeatedly.
- **Workspace membership.** Owner-only today; no sharing between `auth.uid()` users.

## License

MIT — see [LICENSE](LICENSE).
