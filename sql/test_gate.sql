-- ============================================================================
-- Warrant — test_gate.sql
--
-- End-to-end gate test, in pure SQL so it runs on psql and on PGlite alike.
--   psql ... -f sql/test_gate.sql
--
-- Covers:
--   T0  seeded chain verifies
--   T1  ALLOW within mandate
--   T2  DENY  OVER_PER_ACTION_CAP
--   T3  DENY  TOOL_NOT_GRANTED
--   T4  DENY  INVALID_AMOUNT
--   T5  ALLOW x2 then DENY OVER_DAILY_CAP
--   T6  revoke_warrant -> ledger entry -> next call DENY WARRANT_REVOKED
--   T7  DENY  WARRANT_EXPIRED
--   T8  verify_chain passes after all of it
--   T9  tampering with a row  -> verify_chain fails at that receipt
--   T10 tampering with prev_hash -> verify_chain fails at that receipt
--   T11 anon cannot INSERT / UPDATE / DELETE the ledger
--   T12 reset_demo_workspace restores the 3-receipt chain
--   T13 RLS: another signed-in user sees none of my workspace (and NOT_YOURS)
--
-- The whole script runs in ONE transaction and ends with ROLLBACK, so the
-- demo workspace is left exactly as seed.sql created it.
-- ============================================================================

begin;

-- Everything below is the anonymous visitor (the public demo URL) unless a
-- block explicitly switches role.
set local role anon;
select set_config('request.jwt.claim.sub', '', true);

-- ---------------------------------------------------------------------------
-- T0 – T6, T8  (anon)
-- ---------------------------------------------------------------------------
do $$
declare
  v_ws      constant uuid := '11111111-1111-4111-8111-111111111111';
  v_support constant uuid := 'aaaa0000-0000-4000-8000-000000000001';
  v_billing constant uuid := 'bbbb0000-0000-4000-8000-000000000002';
  v_triage  constant uuid := 'cccc0000-0000-4000-8000-000000000003';
  r         record;
  v_count   integer;
begin
  -- T0: seed produced 3 receipts and the chain verifies
  select count(*) into v_count from public.ledger_entries le where le.workspace_id = v_ws;
  if v_count <> 3 then
    raise exception 'T0 expected 3 seeded receipts, got %', v_count;
  end if;
  select * into r from public.verify_chain(v_ws);
  if not r.ok or r.checked <> 3 then
    raise exception 'T0 verify_chain failed: ok=% checked=% bad=%', r.ok, r.checked, r.first_bad_receipt;
  end if;
  raise notice 'PASS T0 seeded chain verifies (% receipts, head %)', r.checked, left(r.head_hash, 12);

  -- T1: ALLOW within the mandate. Support Bot may issue_refund up to $200.
  --     Today already has $40 allowed (R-000001), so $40 more leaves $420.
  select * into r from public.evaluate_action(v_support, 'issue_refund', 4000, 'customer #2001');
  if r.decision <> 'ALLOW' or r.reason_code <> 'OK' or r.receipt_no <> 'R-000004' then
    raise exception 'T1 ALLOW failed: % % %', r.decision, r.reason_code, r.receipt_no;
  end if;
  if r.remaining_today_cents <> 42000 then
    raise exception 'T1 remaining_today_cents expected 42000, got %', r.remaining_today_cents;
  end if;
  if r.entry_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'T1 entry_hash is not sha256 hex: %', r.entry_hash;
  end if;
  raise notice 'PASS T1 ALLOW within mandate ($40) -> % / % / % / remaining $%',
    r.decision, r.reason_code, r.receipt_no, r.remaining_today_cents / 100;

  -- T2: $250 exceeds the $200 per-action cap
  select * into r from public.evaluate_action(v_support, 'issue_refund', 25000, 'customer #2002');
  if r.decision <> 'DENY' or r.reason_code <> 'OVER_PER_ACTION_CAP' or r.receipt_no <> 'R-000005' then
    raise exception 'T2 OVER_PER_ACTION_CAP failed: % % %', r.decision, r.reason_code, r.receipt_no;
  end if;
  if r.remaining_today_cents <> 42000 then
    raise exception 'T2 a denied call must not change the daily remainder (got %)', r.remaining_today_cents;
  end if;
  raise notice 'PASS T2 DENY over per-action cap ($250 > $200) -> % / % / %',
    r.decision, r.reason_code, r.receipt_no;

  -- T3: a tool the warrant never granted
  select * into r from public.evaluate_action(v_support, 'export_customers', 0, 'all customers');
  if r.decision <> 'DENY' or r.reason_code <> 'TOOL_NOT_GRANTED' then
    raise exception 'T3 TOOL_NOT_GRANTED failed: % %', r.decision, r.reason_code;
  end if;
  raise notice 'PASS T3 DENY tool not granted (export_customers) -> % / %', r.decision, r.reason_code;

  -- T4: a negative amount is not a number the gate will reason about
  select * into r from public.evaluate_action(v_support, 'issue_refund', -100, 'customer #2003');
  if r.decision <> 'DENY' or r.reason_code <> 'INVALID_AMOUNT' then
    raise exception 'T4 INVALID_AMOUNT failed: % %', r.decision, r.reason_code;
  end if;
  raise notice 'PASS T4 DENY invalid amount (-$1.00) -> % / %', r.decision, r.reason_code;

  -- T5: daily cap. $80 is spent today; two $200 calls reach $480; the next $50
  --     would cross the $500 daily cap.
  select * into r from public.evaluate_action(v_support, 'issue_refund', 20000, 'customer #2004');
  if r.decision <> 'ALLOW' or r.reason_code <> 'OK' or r.remaining_today_cents <> 22000 then
    raise exception 'T5a failed: % % remaining %', r.decision, r.reason_code, r.remaining_today_cents;
  end if;
  select * into r from public.evaluate_action(v_support, 'send_email', 20000, 'customer #2005');
  if r.decision <> 'ALLOW' or r.reason_code <> 'OK' or r.remaining_today_cents <> 2000 then
    raise exception 'T5b failed: % % remaining %', r.decision, r.reason_code, r.remaining_today_cents;
  end if;
  select * into r from public.evaluate_action(v_support, 'issue_refund', 5000, 'customer #2006');
  if r.decision <> 'DENY' or r.reason_code <> 'OVER_DAILY_CAP' then
    raise exception 'T5c failed: % %', r.decision, r.reason_code;
  end if;
  raise notice 'PASS T5 daily cap: $200 ALLOW, $200 ALLOW, $50 DENY OVER_DAILY_CAP';

  -- T6: revoke Billing Bot -> ledger entry -> next call is refused
  select * into r from public.revoke_warrant(v_billing);
  if not r.revoked or r.receipt_no is null then
    raise exception 'T6 revoke_warrant failed: %', r;
  end if;
  raise notice 'PASS T6a revoke_warrant -> revoked=%, receipt %', r.revoked, r.receipt_no;

  -- revoking again is idempotent and adds no new receipt
  select * into r from public.revoke_warrant(v_billing);
  if r.revoked then
    raise exception 'T6 revoke_warrant should be idempotent';
  end if;

  select * into r from public.evaluate_action(v_billing, 'pay_invoice', 5000, 'vendor #77');
  if r.decision <> 'DENY' or r.reason_code <> 'WARRANT_REVOKED' then
    raise exception 'T6b WARRANT_REVOKED failed: % %', r.decision, r.reason_code;
  end if;
  raise notice 'PASS T6b next call after revoke -> % / %', r.decision, r.reason_code;

  -- T6c: the seeded revoked example (Inbox Triage) is refused too
  select * into r from public.evaluate_action(v_triage, 'send_email', 0, 'shared inbox');
  if r.decision <> 'DENY' or r.reason_code <> 'WARRANT_REVOKED' then
    raise exception 'T6c failed: % %', r.decision, r.reason_code;
  end if;

  -- T8: the whole chain still verifies before tampering
  select * into r from public.verify_chain(v_ws);
  select count(*) into v_count from public.ledger_entries le where le.workspace_id = v_ws;
  if not r.ok or r.checked <> v_count then
    raise exception 'T8 verify_chain failed after % receipts: ok=% bad=%', v_count, r.ok, r.first_bad_receipt;
  end if;
  raise notice 'PASS T8 verify_chain ok over % receipts (head %)', r.checked, left(r.head_hash, 12);
end
$$;

-- ---------------------------------------------------------------------------
-- T7: an expired warrant is refused (owner creates it, anon calls the gate)
-- ---------------------------------------------------------------------------
reset role;
insert into public.warrants (
  id, workspace_id, agent_name, purpose, allowed_tools,
  per_action_cap_cents, per_day_cap_cents, expires_at, status, granted_by
) values (
  'dddd0000-0000-4000-8000-000000000004',
  '11111111-1111-4111-8111-111111111111',
  'Expired Example', 'test fixture: a warrant whose time has run out',
  array['send_email'], 0, 0, now() - interval '1 hour', 'active', 'test'
);
set local role anon;

do $$
declare
  r record;
begin
  select * into r from public.evaluate_action('dddd0000-0000-4000-8000-000000000004', 'send_email', 0, 'anyone');
  if r.decision <> 'DENY' or r.reason_code <> 'WARRANT_EXPIRED' then
    raise exception 'T7 WARRANT_EXPIRED failed: % %', r.decision, r.reason_code;
  end if;
  raise notice 'PASS T7 DENY warrant expired -> % / %', r.decision, r.reason_code;
end
$$;

-- ---------------------------------------------------------------------------
-- T9: tamper with one ledger row (as the table owner / service role would)
--     -> verify_chain must stop at that receipt.
-- ---------------------------------------------------------------------------
reset role;
update public.ledger_entries
   set amount_cents = amount_cents + 1
 where workspace_id = '11111111-1111-4111-8111-111111111111'
   and receipt_no = 'R-000001';
set local role anon;

do $$
declare
  r record;
begin
  select * into r from public.verify_chain('11111111-1111-4111-8111-111111111111');
  if r.ok or r.first_bad_receipt <> 'R-000001' then
    raise exception 'T9 tamper detection failed: ok=% bad=%', r.ok, r.first_bad_receipt;
  end if;
  if r.detail not like 'ENTRY_HASH_MISMATCH%' then
    raise exception 'T9 unexpected detail: %', r.detail;
  end if;
  raise notice 'PASS T9 tampered amount on R-000001 -> ok=%, first_bad=%, %',
    r.ok, r.first_bad_receipt, split_part(r.detail, ':', 1);
end
$$;

-- restore the row, then T10: rewrite prev_hash of R-000003
reset role;
update public.ledger_entries
   set amount_cents = amount_cents - 1
 where workspace_id = '11111111-1111-4111-8111-111111111111'
   and receipt_no = 'R-000001';
update public.ledger_entries
   set prev_hash = repeat('0', 64)
 where workspace_id = '11111111-1111-4111-8111-111111111111'
   and receipt_no = 'R-000003';
set local role anon;

do $$
declare
  r record;
begin
  select * into r from public.verify_chain('11111111-1111-4111-8111-111111111111');
  if r.ok or r.first_bad_receipt <> 'R-000003' then
    raise exception 'T10 prev_hash tamper detection failed: ok=% bad=%', r.ok, r.first_bad_receipt;
  end if;
  if r.detail not like 'PREV_HASH_MISMATCH%' then
    raise exception 'T10 unexpected detail: %', r.detail;
  end if;
  raise notice 'PASS T10 rewritten prev_hash on R-000003 -> ok=%, first_bad=%, %',
    r.ok, r.first_bad_receipt, split_part(r.detail, ':', 1);
end
$$;

-- ---------------------------------------------------------------------------
-- T11: anon cannot write the ledger directly (no grant, RLS on)
-- ---------------------------------------------------------------------------
do $$
declare
  v_rows integer;
begin
  begin
    insert into public.ledger_entries (
      workspace_id, agent_name, tool, amount_cents, counterparty,
      decision, reason_code, receipt_no, occurred_at, prev_hash, entry_hash
    ) values (
      '11111111-1111-4111-8111-111111111111', 'Rogue Agent', 'issue_refund', 99999, '',
      'ALLOW', 'OK', 'R-999999', now(), repeat('a', 64), repeat('b', 64)
    );
    raise exception 'T11 anon INSERT into ledger_entries unexpectedly succeeded';
  exception when insufficient_privilege then
    raise notice 'PASS T11a anon INSERT into ledger_entries -> permission denied';
  end;

  begin
    update public.ledger_entries set amount_cents = 1
     where workspace_id = '11111111-1111-4111-8111-111111111111';
    raise exception 'T11 anon UPDATE on ledger_entries unexpectedly succeeded';
  exception when insufficient_privilege then
    raise notice 'PASS T11b anon UPDATE on ledger_entries -> permission denied';
  end;

  begin
    delete from public.ledger_entries
     where workspace_id = '11111111-1111-4111-8111-111111111111';
    raise exception 'T11 anon DELETE on ledger_entries unexpectedly succeeded';
  exception when insufficient_privilege then
    raise notice 'PASS T11c anon DELETE on ledger_entries -> permission denied';
  end;

  -- anon can read the demo ledger (that is what the public page shows)
  select count(*) into v_rows from public.ledger_entries
   where workspace_id = '11111111-1111-4111-8111-111111111111';
  if v_rows < 3 then
    raise exception 'T11 anon should be able to read the demo ledger (got % rows)', v_rows;
  end if;
  raise notice 'PASS T11d anon SELECT on demo ledger -> % rows visible', v_rows;
end
$$;

-- ---------------------------------------------------------------------------
-- T12: reset_demo_workspace restores the clean 3-receipt chain
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  select * into r from public.reset_demo_workspace();
  if not r.reset or r.checked <> 3 then
    raise exception 'T12 reset failed: reset=% checked=%', r.reset, r.checked;
  end if;
  select * into r from public.verify_chain('11111111-1111-4111-8111-111111111111');
  if not r.ok or r.checked <> 3 then
    raise exception 'T12 verify after reset failed: ok=% checked=%', r.ok, r.checked;
  end if;
  raise notice 'PASS T12 reset_demo_workspace -> 3 receipts, chain verified (head %)', left(r.head_hash, 12);
end
$$;

-- ---------------------------------------------------------------------------
-- T13: RLS isolation between two signed-in users; anon sees only the demo
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', 'user-a', true);

do $$
declare
  v_ws_a   uuid;
  v_w_a    uuid;
  v_count  integer;
  r        record;
begin
  insert into public.workspaces (name) values ('Workspace A') returning id into v_ws_a;
  insert into public.warrants (workspace_id, agent_name, allowed_tools, per_action_cap_cents,
                               per_day_cap_cents, expires_at)
  values (v_ws_a, 'Research Bot', array['send_email'], 0, 0, now() + interval '1 day')
  returning id into v_w_a;

  select * into r from public.evaluate_action(v_w_a, 'send_email', 0, 'team');
  if r.decision <> 'ALLOW' then
    raise exception 'T13a user-a gate call failed: % %', r.decision, r.reason_code;
  end if;
  select * into r from public.verify_chain(v_ws_a);
  if not r.ok or r.checked <> 1 then
    raise exception 'T13a user-a verify failed';
  end if;

  select count(*) into v_count from public.workspaces;
  if v_count <> 2 then
    raise exception 'T13a user-a should see demo + own workspace (got %)', v_count;
  end if;
  raise notice 'PASS T13a user-a: own workspace created, gate ALLOW, chain verified';

  -- now act as user-b
  perform set_config('request.jwt.claim.sub', 'user-b', true);

  select count(*) into v_count from public.workspaces where id = v_ws_a;
  if v_count <> 0 then raise exception 'T13b user-b can see user-a workspace'; end if;
  select count(*) into v_count from public.warrants where workspace_id = v_ws_a;
  if v_count <> 0 then raise exception 'T13b user-b can see user-a warrants'; end if;
  select count(*) into v_count from public.ledger_entries where workspace_id = v_ws_a;
  if v_count <> 0 then raise exception 'T13b user-b can see user-a ledger'; end if;

  -- user-b cannot use user-a's warrant, even knowing its id
  select * into r from public.evaluate_action(v_w_a, 'send_email', 0, 'team');
  if r.decision <> 'DENY' or r.reason_code <> 'NOT_YOURS' then
    raise exception 'T13b expected NOT_YOURS, got % %', r.decision, r.reason_code;
  end if;

  -- user-b cannot attach a warrant to user-a's workspace
  begin
    insert into public.warrants (workspace_id, agent_name, allowed_tools, expires_at)
    values (v_ws_a, 'Intruder', array['send_email'], now() + interval '1 day');
    raise exception 'T13b user-b inserted a warrant into user-a workspace';
  exception when insufficient_privilege then
    null; -- expected: RLS with check violation
  end;

  -- anon still sees only the demo workspace
  perform set_config('request.jwt.claim.sub', '', true);
  reset role;
  set local role anon;
  select count(*) into v_count from public.workspaces;
  if v_count <> 1 then raise exception 'T13c anon should see exactly the demo workspace (got %)', v_count; end if;
  raise notice 'PASS T13b/c user-b sees 0 of user-a rows, gate says NOT_YOURS, anon sees only demo';
end
$$;

-- leave the database exactly as seed.sql left it
rollback;
