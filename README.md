# Warrant

> **A prompt is a suggestion. A warrant is a gate.**

Warrant gives AI agents **written authority**: which tools an agent may call, how much it may spend
per action and per day, and until when. A PostgreSQL function — not the prompt, not a system
message — checks every request before it happens, and every decision, **allowed or denied**, is
written to a SHA-256 hash-chained ledger that anyone can verify.

- Category: **`#workplace-efficiency`** — AWS Amplify Your Ideas Competition
- Status: **local MVP** (this repo). Amplify deployment, live URL and demo video are pending the
  AWS build session — see [Deploy](#deploy-amplify-gen-3) and [Proof](#proof-of-the-amplify-skill).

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
| **Ledger** (`ledger_entries`) | Append-only. Every receipt's hash covers the previous hash, so editing one row breaks the chain at that receipt. |
| **Revoke** (`revoke_warrant`) | One click. Adds a control entry, and the very next call is `DENY — WARRANT_REVOKED`. |
| **Verify chain** (`verify_chain`) | Recomputes the whole chain from `GENESIS` and names the first broken receipt. |
| **Demo workspace** | Public, no sign-in: three sample warrants, two scenarios in one click, tamper simulation, reset. |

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

## Try it in 30 seconds (no account, no install)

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
        PostgreSQL — public.evaluate_action()   [SECURITY DEFINER]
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

## Tests

Three independent layers, all runnable offline.

| Layer | Command | What it proves |
|---|---|---|
| SQL gate on a real PostgreSQL engine (PGlite 0.6.4 / PostgreSQL 19.0 WASM) | `npm install && npm run test:sql` | T0–T13: ALLOW → DENY (cap, tool, amount, daily) → revoke → DENY revoked → expired → verify → tamper detect → anon write denied → reset → RLS isolation |
| Pure-Python reference verifier | `python3 tests/verify_logic.py` | The same rules and hash chain in ~150 readable lines, no dependencies |
| Headless browser UI test | `npm i -D playwright && npx playwright install chromium && node tests/ui_test.mjs` | 29 checks: scenarios, verdicts, revoke, verify, tamper alert, reset, new/edit warrant, CSV, mobile 390px, no page errors |

Latest results are recorded in [`docs/TEST_LOG.md`](docs/TEST_LOG.md) (SQL 19/19 assertions,
logic 12/12, UI 29/29). Screenshots the UI test takes are in [`docs/screenshots/`](docs/screenshots).

### SQL files

| File | Purpose |
|---|---|
| `sql/schema.sql` | Tables, `ledger_hash`, `evaluate_action`, `revoke_warrant`, `verify_chain`, `reset_demo_workspace`, RLS policies, grants |
| `sql/seed.sql` | Demo workspace, 3 warrants, 3 opening receipts |
| `sql/test_gate.sql` | The T0–T13 test suite (pure SQL, one transaction, ends in `ROLLBACK`) |
| `sql/local_harness.sql` | **Local only:** emulates `anon`/`authenticated` roles and `auth.uid()` for plain PostgreSQL/PGlite |
| `sql/tamper.sql` | Manual tamper demo: edits one ledger row so `verify_chain` catches it |

Run the SQL suite with psql too (any PostgreSQL 14+):

```bash
psql "$DATABASE_URL" -f sql/local_harness.sql -f sql/schema.sql -f sql/seed.sql -f sql/test_gate.sql
```

## Deploy (Amplify Gen 3)

> Not done yet in this repo snapshot. Steps for the AWS build session:

```bash
# 1. AWS CLI v2 ≥ 2.43 with the Amplify Gen 3 commands and the aws-amplify skill
aws --version
aws agent-toolkit add-skill --skill-name aws-amplify
aws agent-toolkit list-installed-skills

# 2. Create the full-stack backend (amplify.jsonc, migrations/, client SDK)
aws amplifygen3 local init --type fullstack

# 3. Put sql/schema.sql + sql/seed.sql in migrations/<timestamp>_warrant_gate.sql
#    (strip `sql/local_harness.sql` — Amplify provides roles and auth.uid() already)
aws amplifygen3 deploy                    # preview
aws amplifygen3 db lint --env preview --level info --fail-on error --psql "$(command -v psql)"

# 4. Switch frontend/api.js → AmplifyBackend (VITE_WARRANT_DATA_API_URL + publishable key)
#    from .env.example, then
aws amplifygen3 deploy --env production   # → https://warrant-gate.amplify.app
```

`amplify.yml` publishes `frontend/` as static assets (no build step).

## Proof of the Amplify skill

> **Placeholder — to be captured during the AWS build session (not yet run).**
> The competition requires proof that the AWS Agent Toolkit's Amplify skill was installed and used.
> Files below will be filled with real command output; nothing here is claimed as done yet.

- [ ] `docs/evidence/01-aws-version.txt` — `aws --version` (≥ 2.43.0) + `aws amplifygen3 help`
- [ ] `docs/evidence/02-skill-install.txt` — `aws agent-toolkit add-skill --skill-name aws-amplify`
- [ ] `docs/evidence/03-skill-installed.txt` — `aws agent-toolkit list-installed-skills` (row: `aws-amplify`)
- [ ] `docs/evidence/04-skill-loaded-in-build.png` — the build session reading `aws-amplify/SKILL.md`
- [ ] `docs/evidence/05-build-journal.md` — timestamped log: install → scaffold → migration → first deploy → gate RPC → failures/fixes
- [x] **What this local MVP was built with:** the plain Agent SDK coding session (no AWS account yet); the SQL, frontend and tests here are the app scaffold that the Amplify skill workflow will deploy.

## Cost

| Item | Cost |
|---|---|
| Amplify Basic plan (target: free tier) | $0/month — 5 vCPU-hours compute, 1M CDN requests, 100 GB transfer, **100 BCU-hours per backend/month**, 2 GB DB storage; Basic has no overage billing (limits pause instead) |
| External paid services | **none** — no Bedrock, S3, or Polly is connected |
| This repo (local demo + tests) | $0 — static files + WASM PostgreSQL |

Operational note: on the Basic plan a backend pauses after 7 days without use and monthly BCU
limits reset at the start of the UTC month; the production plan keeps a 2-day visit cadence during
judging (2027-01-16 → 2027-02-13 KST).

## What I deliberately did not build

- Multi-user workspaces, invitations, or roles beyond owner/anon
- Email notifications or Slack alerts
- Any LLM call — Warrant is the gate, not another agent
- Any personally identifying sample data (all names, customers, and companies are fictional)

## AI disclosure

Built with AI assistance (an AI coding agent session) from my specification and test plan. Every
gate rule in this repo is exercised by the SQL, Python and browser tests above.

## License

MIT — see [LICENSE](LICENSE).
