# Warrant — test log

- Run: 2026-12-31 15:47 KST (local build box, no AWS account)
- Node v24.24.0 · Python 3.12.16 · PGlite 0.6.4 (PostgreSQL 19.0 WASM) · Chromium headless shell 161 (Playwright)
- Result: **SQL 19/19 assertions · Python logic 12/12 checks · UI 29/29 checks**

```text
=== python3 tests/verify_logic.py ===
PASS  T0 seeded chain verifies — 3 receipts, head af4a831c7c24…
PASS  T1 ALLOW within mandate ($40) — ALLOW/OK R-000004 remaining $420
PASS  T2 DENY over per-action cap ($250 > $200) — DENY/OVER_PER_ACTION_CAP R-000005
PASS  T3 DENY tool not granted — DENY/TOOL_NOT_GRANTED
PASS  T4 DENY invalid amount — DENY/INVALID_AMOUNT
PASS  T5 daily cap ($200 ALLOW, $200 ALLOW, $50 DENY) — ALLOW/ALLOW/DENY OVER_DAILY_CAP
PASS  T6 revoke -> next call DENY WARRANT_REVOKED — revoked receipt R-000011; then DENY/WARRANT_REVOKED R-000012
PASS  T7 DENY warrant expired — DENY/WARRANT_EXPIRED
PASS  T8 verify chain after all decisions — 13 receipts intact, head 1039abb1c7ce…
PASS  T9 tampered row detected at R-000001 — ok=False first_bad=R-000001 ENTRY_HASH_MISMATCH
PASS  T10 rewritten prev_hash detected at R-000003 — ok=False first_bad=R-000003 PREV_HASH_MISMATCH
PASS  T11 restored chain verifies again — 13 receipts intact

ALL LOGIC CHECKS PASSED — 12 checks

=== node tests/run_pglite.mjs ===
Warrant SQL test — PGlite (PostgreSQL WASM)

ok  local_harness.sql
ok  schema.sql
ok  seed.sql

Running sql/test_gate.sql (T0–T13)

  PASS T0 seeded chain verifies (3 receipts, head 3481e4b0a7ba)
  PASS T1 ALLOW within mandate ($40) -> ALLOW / OK / R-000004 / remaining $420
  PASS T2 DENY over per-action cap ($250 > $200) -> DENY / OVER_PER_ACTION_CAP / R-000005
  PASS T3 DENY tool not granted (export_customers) -> DENY / TOOL_NOT_GRANTED
  PASS T4 DENY invalid amount (-$1.00) -> DENY / INVALID_AMOUNT
  PASS T5 daily cap: $200 ALLOW, $200 ALLOW, $50 DENY OVER_DAILY_CAP
  PASS T6a revoke_warrant -> revoked=t, receipt R-000011
  PASS T6b next call after revoke -> DENY / WARRANT_REVOKED
  PASS T8 verify_chain ok over 13 receipts (head f6e63bbba8f6)
  PASS T7 DENY warrant expired -> DENY / WARRANT_EXPIRED
  PASS T9 tampered amount on R-000001 -> ok=f, first_bad=R-000001, ENTRY_HASH_MISMATCH
  PASS T10 rewritten prev_hash on R-000003 -> ok=f, first_bad=R-000003, PREV_HASH_MISMATCH
  PASS T11a anon INSERT into ledger_entries -> permission denied
  PASS T11b anon UPDATE on ledger_entries -> permission denied
  PASS T11c anon DELETE on ledger_entries -> permission denied
  PASS T11d anon SELECT on demo ledger -> 14 rows visible
  PASS T12 reset_demo_workspace -> 3 receipts, chain verified (head 8c791e727a71)
  PASS T13a user-a: own workspace created, gate ALLOW, chain verified
  PASS T13b/c user-b sees 0 of user-a rows, gate says NOT_YOURS, anon sees only demo
ok  test_gate.sql

post-test state: 3 seeded receipts, verify_chain.ok = true

ALL SQL TESTS PASSED — 19 assertions in 2.4s

=== node tests/ui_test.mjs ===
PASS  title is the hook — Warrant — a prompt is a suggestion. A warrant is a gate.
PASS  hero headline present
PASS  recent list shows 3 seeded receipts
PASS  warrant select has 3 warrants
PASS  scenario allow -> ALLOWED / OK / R-000004 — ✓ ALLOWED | OK | 
PASS  scenario cap -> DENIED / OVER_PER_ACTION_CAP / R-000005 — ⛔ DENIED | OVER_PER_ACTION_CAP | 
PASS  scenario revoked -> DENIED / WARRANT_REVOKED — ⛔ DENIED | WARRANT_REVOKED | 
PASS  scenario tool -> DENIED / TOOL_NOT_GRANTED
PASS  empty amount on a valid warrant+tool -> DENIED INVALID_AMOUNT — ⛔ DENIED | INVALID_AMOUNT
PASS  warrants page lists 3 warrants
PASS  Billing Bot is revoked after clicking Revoke — Billing Bot | 
PASS  call after revoke -> DENIED / WARRANT_REVOKED — ⛔ DENIED | WARRANT_REVOKED
PASS  ledger shows all receipts so far — 10 rows
PASS  Verify chain -> CHAIN INTACT — ✓ CHAIN INTACT — 10 receipts verified · head 13fcaa85625c…
PASS  Simulate tampering -> TAMPER DETECTED (red alert) — ✗ TAMPER DETECTED — first broken receipt R-000001 · ENTRY_HASH_MISMATCH
PASS  broken row is highlighted in the table
PASS  ledger filter "Denied" narrows the table — 7 denied rows
PASS  Export CSV downloads warrant-ledger.csv — warrant-ledger.csv
PASS  Reset sample workspace restores 3 seeded receipts — 3 rows
PASS  verify banner cleared after reset
PASS  Verify chain after reset -> CHAIN INTACT over 3
PASS  new warrant issued (4 cards)
PASS  issue notice mentions the receipt — Warrant issued for Research Bot — recorded as R-000004.
PASS  new warrant allows send_email
PASS  edit notice mentions the receipt — Warrant updated for Research Bot — recorded as R-000006.
PASS  edit takes effect on the next call -> DENIED TOOL_NOT_GRANTED
PASS  theme toggle switches theme — dark
PASS  mobile 390px: no horizontal page overflow — overflow 0px
PASS  no uncaught page errors

ALL UI CHECKS PASSED — 29/29
```

=== Live deployment verification — 2026-12-31 16:33~16:42 KST (AWS Amplify Gen 3, ap-southeast-2, Basic $0) ===

--- node tests/test_migration.mjs (the deployed migration file on PGlite) ---
ok  applied 20261231073051_warrant_gate_schema_seed_and_demo_tamper.sql
PASS  seed chain intact (checked=3)
PASS  tamper edited R-000001 $4000 -> $4100
PASS  verify_chain detects tamper (first_bad_receipt=R-000001)
PASS  reset rebuilt the chain (checked=3)
PASS  chain intact after reset
PASS  ALLOW OK R-000004
PASS  DENY OVER_PER_ACTION_CAP R-000005
PASS  DENY WARRANT_REVOKED R-000006
PASS  DENY TOOL_NOT_GRANTED R-000007
PASS  revoke_warrant works
PASS  chain intact after full loop (checked=8)
PASS  anon direct INSERT into ledger_entries is denied

MIGRATION TEST PASSED

--- python3 tests/live_api_e2e.py (LIVE production Data API as anon) ---

PASS  GET /rest/workspaces (anon, RLS demo row)  200 [{'id': '11111111-1111-4111-8111-111111111111', 'name': 'Harbor Street Studio (sample)', 'is_demo': True}]
PASS  ALLOW · OK  R-000004 hash 56988b32225d… remaining 42000
PASS  DENY · OVER_PER_ACTION_CAP  R-000005
PASS  DENY · WARRANT_REVOKED  R-000006
PASS  DENY · TOOL_NOT_GRANTED  R-000007
PASS  revoke_warrant (Billing Bot)  control receipt R-000008
PASS  next call after revoke → DENY · WARRANT_REVOKED  R-000009
PASS  verify_chain → intact  checked 9, head 68f346a5eb1b…
PASS  simulate_tamper_demo edits R-000001  4000 → 4100 cents
PASS  verify_chain → TAMPER DETECTED  first_bad_receipt R-000001 · ENTRY_HASH_MISMATCH: entry content was modified after it was written
PASS  reset_demo_workspace  checked 3
PASS  verify_chain → intact after reset  checked 3
PASS  anon direct INSERT into ledger_entries is denied  HTTP 401 42501

ALL LIVE API CHECKS PASSED
exit=0

--- live browser E2E on https://warrant-gate.amplify.app (remote Chrome, no sign-in) ---
PASS  page loads HTTP 200, mode badge 'LIVE · AWS Amplify Gen 3 Postgres' (config.js injected at build)
PASS  scenario allow -> ✓ ALLOWED · OK · R-000004
PASS  scenario cap -> ⛔ DENIED · OVER_PER_ACTION_CAP · R-000005
PASS  scenario revoked -> ⛔ DENIED · WARRANT_REVOKED · R-000006
PASS  scenario tool -> ⛔ DENIED · TOOL_NOT_GRANTED · R-000007
PASS  Warrants page: owner-only note (form + Edit hidden for anon); revoke Billing Bot -> REVOKED_BY_OWNER R-000008
PASS  call after revoke -> ⛔ DENIED · WARRANT_REVOKED · R-000009
PASS  Ledger Verify chain -> ✓ CHAIN INTACT — 9 receipts verified
PASS  Simulate tampering -> ✗ TAMPER DETECTED — first broken receipt R-000001 · ENTRY_HASH_MISMATCH (R-000001 $40 -> $41 highlighted)
PASS  Reset sample workspace -> 3 opening receipts rebuilt; Verify chain -> ✓ CHAIN INTACT — 3 receipts verified
Screenshots: docs/evidence/08-live-gate-console.png, 09-live-ledger-tampered.png, 12-live-ledger-verified.png
