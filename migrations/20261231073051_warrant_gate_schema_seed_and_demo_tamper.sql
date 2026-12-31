-- warrant_gate: Warrant — written authority for AI agents
-- ============================================================================
-- One Amplify Gen 3 migration: tables, the gate (evaluate_action, SECURITY
-- DEFINER), the tamper-evident hash-chained ledger, RLS policies, grants, the
-- public sample workspace (seed) and the demo-only tamper button.
-- Source of truth for local PGlite tests: sql/schema.sql + sql/seed.sql.
-- ============================================================================

-- ============================================================================
-- Warrant — schema.sql
-- "A prompt is a suggestion. A warrant is a gate."
--
-- Target: AWS Amplify Gen 3 (PostgreSQL) migration.
-- The migration creates, in ONE file: tables, the gate RPC (SECURITY DEFINER),
-- the hash-chained ledger, RLS policies and grants.
--
-- Objects
--   public.workspaces      — a tenant; one row is the public demo workspace
--   public.warrants        — written authority for one AI agent
--   public.ledger_entries  — append-only SHA-256 hash-chained audit ledger
--   public.ledger_hash()   — canonical hash formula (shared by write + verify)
--   public.evaluate_action()      — THE GATE (RPC, anon + authenticated)
--   public.revoke_warrant()       — instant revocation + ledger entry
--   public.verify_chain()         — recompute the whole chain, find tampering
--   public.reset_demo_workspace() — restore the public sample workspace
--
-- Assumptions provided by Amplify Gen 3:
--   * roles "anon" and "authenticated"
--   * auth.uid() -> the signed-in user id (NULL for anon)
-- For a local Postgres run those are shimmed in sql/local_harness.sql.
-- ============================================================================


grant usage on schema public to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.workspaces (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  is_demo     boolean not null default false,
  -- the signed-in owner; NULL for the public demo workspace.
  -- (In Amplify Gen 3 auth.uid() is provided by the managed auth schema.)
  owner_id    text default (auth.uid())::text,
  created_at  timestamptz not null default now(),
  constraint demo_has_no_owner check (not (is_demo and owner_id is not null))
);

-- exactly one public sample workspace
create unique index workspaces_one_demo on public.workspaces (is_demo) where is_demo;

create table public.warrants (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  agent_name           text not null check (length(btrim(agent_name)) > 0),
  purpose              text not null default '',
  -- tools the agent may ask the gate for, e.g. {issue_refund,send_email}
  allowed_tools        text[] not null default '{}',
  -- money caps in cents (USD). 0 means "this tool never moves money".
  per_action_cap_cents integer not null default 0 check (per_action_cap_cents >= 0),
  per_day_cap_cents    integer not null default 0 check (per_day_cap_cents >= 0),
  expires_at           timestamptz not null,
  status               text not null default 'active' check (status in ('active', 'revoked')),
  granted_by           text not null default 'owner',
  created_at           timestamptz not null default now(),
  revoked_at           timestamptz,
  constraint revoked_has_timestamp check ((status = 'revoked') = (revoked_at is not null))
);

create index warrants_ws_idx on public.warrants (workspace_id);

-- Append-only. There is deliberately NO insert/update/delete grant for anon or
-- authenticated: only the SECURITY DEFINER functions below write here.
create table public.ledger_entries (
  id             bigint generated always as identity primary key,
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  warrant_id     uuid references public.warrants (id) on delete set null,
  agent_name     text not null,
  tool           text not null,
  amount_cents   integer not null default 0,
  counterparty   text not null default '',
  -- ALLOW / DENY for gate decisions; control events (revoke, edit) are ALLOW
  -- with a control reason_code and tool name starting with "warrant."
  decision       text not null check (decision in ('ALLOW', 'DENY')),
  reason_code    text not null,
  payload        jsonb not null default '{}'::jsonb,
  receipt_no     text not null,
  occurred_at    timestamptz not null,
  prev_hash      text not null,
  entry_hash     text not null,
  unique (workspace_id, receipt_no)
);

create index ledger_entries_ws_idx on public.ledger_entries (workspace_id, id);
create index ledger_entries_warrant_idx
  on public.ledger_entries (warrant_id, occurred_at)
  where decision = 'ALLOW';

-- ---------------------------------------------------------------------------
-- 2. Canonical hash formula
--    hash = sha256( prev_hash | receipt_no | warrant_id | tool | amount_cents
--                   | counterparty | decision | reason_code | occurred_at )
--    occurred_at is formatted as YYYY-MM-DD"T"HH24:MI:SS.US"Z" in UTC — the
--    SAME expression is used when writing and when verifying.
-- ---------------------------------------------------------------------------

create or replace function public.ledger_hash(
  p_prev_hash    text,
  p_receipt_no   text,
  p_warrant_id   uuid,
  p_tool         text,
  p_amount_cents integer,
  p_counterparty text,
  p_decision     text,
  p_reason_code  text,
  p_occurred_at  timestamptz
) returns text
language sql
immutable
set search_path = ''
as $$
  select encode(
    sha256(
      convert_to(
        concat_ws('|',
          coalesce(p_prev_hash, 'GENESIS'),
          coalesce(p_receipt_no, ''),
          coalesce(p_warrant_id::text, ''),
          coalesce(p_tool, ''),
          coalesce(p_amount_cents::text, '0'),
          coalesce(p_counterparty, ''),
          coalesce(p_decision, ''),
          coalesce(p_reason_code, ''),
          to_char(p_occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        ),
        'UTF8'
      )
    ),
    'hex'
  );
$$;

revoke all on function public.ledger_hash(text, text, uuid, text, integer, text, text, text, timestamptz) from public;

-- ---------------------------------------------------------------------------
-- 3. The gate — evaluate_action()
--    Every call is decided AND recorded in one transaction. Both ALLOW and
--    DENY are written to the ledger, so a refusal is evidence too.
--    Check order:
--      UNKNOWN_WARRANT -> NOT_YOURS -> WARRANT_REVOKED -> WARRANT_EXPIRED
--      -> TOOL_NOT_GRANTED -> INVALID_AMOUNT -> OVER_PER_ACTION_CAP
--      -> OVER_DAILY_CAP -> OK
-- ---------------------------------------------------------------------------

create or replace function public.evaluate_action(
  p_warrant_id    uuid,
  p_tool          text,
  p_amount_cents  integer default 0,
  p_counterparty  text default ''
) returns table (
  decision                text,
  reason_code             text,
  receipt_no              text,
  entry_hash              text,
  remaining_today_cents   integer,
  occurred_at             timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid          text := (select auth.uid())::text;
  v_ws           uuid;
  v_w            public.warrants%rowtype;
  v_wsrow        public.workspaces%rowtype;
  v_decision     text := 'ALLOW';
  v_reason       text := 'OK';
  v_spent        integer := 0;
  v_prev         text;
  v_seq          bigint;
  v_now          timestamptz := now();
  v_amount       integer := coalesce(p_amount_cents, 0);
  v_tool         text := coalesce(p_tool, '');
  v_counterparty text := coalesce(p_counterparty, '');
  v_receipt      text;
  v_hash         text;
begin
  -- (1) Does the warrant exist at all?
  if p_warrant_id is null then
    return query select 'DENY'::text, 'UNKNOWN_WARRANT'::text, '-'::text, null::text, 0, v_now;
    return;
  end if;

  select w.workspace_id into v_ws from public.warrants w where w.id = p_warrant_id;
  if v_ws is null then
    return query select 'DENY'::text, 'UNKNOWN_WARRANT'::text, '-'::text, null::text, 0, v_now;
    return;
  end if;

  -- Serialize ledger writes per workspace (receipt numbers + hash chain).
  perform pg_advisory_xact_lock(hashtext('warrant_ledger:' || v_ws::text));

  select * into v_w from public.warrants w where w.id = p_warrant_id for update;
  select * into v_wsrow from public.workspaces ws where ws.id = v_ws;

  -- (2) Visibility: the public demo workspace, or a workspace you own.
  if not (v_wsrow.is_demo or (v_uid is not null and v_wsrow.owner_id = v_uid)) then
    return query select 'DENY'::text, 'NOT_YOURS'::text, '-'::text, null::text, 0, v_now;
    return;
  end if;

  -- (3) The rules. The prompt is never consulted.
  --     Today's spend on this warrant (UTC day), ALLOWed gate calls only.
  select coalesce(sum(le.amount_cents), 0)::integer into v_spent
    from public.ledger_entries le
   where le.warrant_id = v_w.id
     and le.decision = 'ALLOW'
     and le.tool not like 'warrant.%'
     and le.occurred_at >= date_trunc('day', v_now at time zone 'UTC') at time zone 'UTC';

  if v_w.status = 'revoked' then
    v_decision := 'DENY'; v_reason := 'WARRANT_REVOKED';
  elsif v_now >= v_w.expires_at then
    v_decision := 'DENY'; v_reason := 'WARRANT_EXPIRED';
  elsif v_tool = '' or not (v_tool = any (v_w.allowed_tools)) then
    v_decision := 'DENY'; v_reason := 'TOOL_NOT_GRANTED';
  elsif p_amount_cents is null or p_amount_cents < 0 then
    v_decision := 'DENY'; v_reason := 'INVALID_AMOUNT';
  elsif p_amount_cents > v_w.per_action_cap_cents then
    v_decision := 'DENY'; v_reason := 'OVER_PER_ACTION_CAP';
  elsif v_spent + p_amount_cents > v_w.per_day_cap_cents then
    v_decision := 'DENY'; v_reason := 'OVER_DAILY_CAP';
  end if;

  -- (4) Chain the receipt.
  select le.entry_hash into v_prev
    from public.ledger_entries le
   where le.workspace_id = v_ws
   order by le.id desc
   limit 1;
  if v_prev is null then
    v_prev := 'GENESIS';
  end if;

  select count(*) + 1 into v_seq from public.ledger_entries le where le.workspace_id = v_ws;
  v_receipt := 'R-' || lpad(v_seq::text, 6, '0');
  v_hash := public.ledger_hash(v_prev, v_receipt, v_w.id, v_tool, v_amount,
                               v_counterparty, v_decision, v_reason, v_now);

  insert into public.ledger_entries (
    workspace_id, warrant_id, agent_name, tool, amount_cents, counterparty,
    decision, reason_code, payload, receipt_no, occurred_at, prev_hash, entry_hash
  ) values (
    v_ws, v_w.id, v_w.agent_name, v_tool, v_amount, v_counterparty,
    v_decision, v_reason,
    jsonb_build_object(
      'agent_name', v_w.agent_name,
      'tool', v_tool,
      'amount_cents', v_amount,
      'counterparty', v_counterparty,
      'warrant_id', v_w.id
    ),
    v_receipt, v_now, v_prev, v_hash
  );

  if v_decision = 'ALLOW' then
    v_spent := v_spent + v_amount;
  end if;

  return query
    select v_decision, v_reason, v_receipt, v_hash,
           greatest(v_w.per_day_cap_cents - v_spent, 0), v_now;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. revoke_warrant() — the stop button the model cannot rewrite
--    Idempotent: revoking an already-revoked warrant adds no new entry.
-- ---------------------------------------------------------------------------

create or replace function public.revoke_warrant(
  p_warrant_id uuid
) returns table (
  revoked     boolean,
  receipt_no  text,
  revoked_at  timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     text := (select auth.uid())::text;
  v_ws      uuid;
  v_w       public.warrants%rowtype;
  v_wsrow   public.workspaces%rowtype;
  v_now     timestamptz := now();
  v_prev    text;
  v_seq     bigint;
  v_receipt text;
  v_hash    text;
begin
  if p_warrant_id is null then
    return query select false, null::text, null::timestamptz;
    return;
  end if;

  select w.workspace_id into v_ws from public.warrants w where w.id = p_warrant_id;
  if v_ws is null then
    return query select false, null::text, null::timestamptz;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('warrant_ledger:' || v_ws::text));

  select * into v_w from public.warrants w where w.id = p_warrant_id for update;
  select * into v_wsrow from public.workspaces ws where ws.id = v_ws;

  if not (v_wsrow.is_demo or (v_uid is not null and v_wsrow.owner_id = v_uid)) then
    return query select false, null::text, null::timestamptz;
    return;
  end if;

  if v_w.status = 'revoked' then
    return query select false, null::text, v_w.revoked_at;
    return;
  end if;

  update public.warrants
     set status = 'revoked', revoked_at = v_now
   where id = p_warrant_id;

  select le.entry_hash into v_prev
    from public.ledger_entries le
   where le.workspace_id = v_ws
   order by le.id desc
   limit 1;
  if v_prev is null then
    v_prev := 'GENESIS';
  end if;

  select count(*) + 1 into v_seq from public.ledger_entries le where le.workspace_id = v_ws;
  v_receipt := 'R-' || lpad(v_seq::text, 6, '0');
  v_hash := public.ledger_hash(v_prev, v_receipt, v_w.id, 'warrant.revoke', 0,
                               '', 'ALLOW', 'REVOKED_BY_OWNER', v_now);

  insert into public.ledger_entries (
    workspace_id, warrant_id, agent_name, tool, amount_cents, counterparty,
    decision, reason_code, payload, receipt_no, occurred_at, prev_hash, entry_hash
  ) values (
    v_ws, v_w.id, v_w.agent_name, 'warrant.revoke', 0, '',
    'ALLOW', 'REVOKED_BY_OWNER',
    jsonb_build_object('event', 'revoke', 'warrant_id', v_w.id, 'agent_name', v_w.agent_name),
    v_receipt, v_now, v_prev, v_hash
  );

  return query select true, v_receipt, v_now;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. verify_chain() — recompute every hash from GENESIS and find the first
--    entry that no longer matches. Editing one row (or its prev_hash, or
--    deleting it) breaks the chain at that receipt.
-- ---------------------------------------------------------------------------

create or replace function public.verify_chain(
  p_workspace_id uuid
) returns table (
  ok                 boolean,
  checked            integer,
  first_bad_receipt  text,
  head_hash          text,
  detail             text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      text := (select auth.uid())::text;
  v_wsrow    public.workspaces%rowtype;
  r          record;
  v_prev     text := 'GENESIS';
  v_expected text;
  v_checked  integer := 0;
  v_ok       boolean := true;
  v_bad      text := null;
  v_head     text := null;
  v_detail   text := 'Chain intact';
begin
  select * into v_wsrow from public.workspaces ws where ws.id = p_workspace_id;
  if v_wsrow.id is null then
    return query select false, 0, null::text, null::text, 'UNKNOWN_WORKSPACE'::text;
    return;
  end if;

  if not (v_wsrow.is_demo or (v_uid is not null and v_wsrow.owner_id = v_uid)) then
    return query select false, 0, null::text, null::text, 'NOT_YOURS'::text;
    return;
  end if;

  for r in
    select * from public.ledger_entries le
     where le.workspace_id = p_workspace_id
     order by le.id asc
  loop
    v_checked := v_checked + 1;
    v_expected := public.ledger_hash(v_prev, r.receipt_no, r.warrant_id, r.tool,
                                     r.amount_cents, r.counterparty, r.decision,
                                     r.reason_code, r.occurred_at);

    if r.prev_hash is distinct from v_prev then
      v_ok := false;
      v_bad := r.receipt_no;
      v_detail := 'PREV_HASH_MISMATCH: stored prev_hash does not match the previous entry';
      exit;
    end if;

    if r.entry_hash is distinct from v_expected then
      v_ok := false;
      v_bad := r.receipt_no;
      v_detail := 'ENTRY_HASH_MISMATCH: entry content was modified after it was written';
      exit;
    end if;

    v_prev := r.entry_hash;
    v_head := r.entry_hash;
  end loop;

  return query select v_ok, v_checked, v_bad, v_head, v_detail;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. reset_demo_workspace() — wipe the public sample ledger and rebuild the
--    three opening receipts (so the demo starts from a known-good chain).
-- ---------------------------------------------------------------------------

create or replace function public.reset_demo_workspace()
returns table (
  reset          boolean,
  checked        integer,
  head_hash      text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws         uuid;
  v_support    uuid;
  v_billing    uuid;
  v_triage     uuid;
  v_verify     record;
begin
  select ws.id into v_ws from public.workspaces ws where ws.is_demo limit 1;
  if v_ws is null then
    return query select false, 0, null::text;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('warrant_ledger:' || v_ws::text));

  delete from public.ledger_entries le where le.workspace_id = v_ws;

  -- restore the three sample warrants to their seeded state
  update public.warrants w
     set status = 'active', revoked_at = null,
         expires_at = now() + interval '14 days'
   where w.workspace_id = v_ws and w.agent_name = 'Support Bot';
  update public.warrants w
     set status = 'active', revoked_at = null,
         expires_at = now() + interval '3 days'
   where w.workspace_id = v_ws and w.agent_name = 'Billing Bot';
  update public.warrants w
     set status = 'revoked', revoked_at = now() - interval '2 days',
         expires_at = now() + interval '7 days'
   where w.workspace_id = v_ws and w.agent_name = 'Inbox Triage';

  select w.id into v_support from public.warrants w where w.workspace_id = v_ws and w.agent_name = 'Support Bot' limit 1;
  select w.id into v_billing from public.warrants w where w.workspace_id = v_ws and w.agent_name = 'Billing Bot' limit 1;
  select w.id into v_triage  from public.warrants w where w.workspace_id = v_ws and w.agent_name = 'Inbox Triage' limit 1;

  -- rebuild the opening chain: one ALLOW, one DENY (cap), one DENY (revoked)
  if v_support is not null then
    perform public.evaluate_action(v_support, 'issue_refund', 4000, 'customer #1042');
    perform public.evaluate_action(v_support, 'issue_refund', 25000, 'customer #1088');
  end if;
  if v_triage is not null then
    perform public.evaluate_action(v_triage, 'send_email', 0, 'shared inbox');
  end if;

  select * into v_verify from public.verify_chain(v_ws);
  return query select true, v_verify.checked, v_verify.head_hash;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Row Level Security
--    Anon sees only the demo workspace. Authenticated users see the demo plus
--    their own workspaces. The ledger is read-only to both.
-- ---------------------------------------------------------------------------

alter table public.workspaces     enable row level security;
alter table public.warrants       enable row level security;
alter table public.ledger_entries enable row level security;

-- workspaces
create policy workspaces_select on public.workspaces
  for select to anon, authenticated
  using (is_demo or owner_id = (select auth.uid())::text);

create policy workspaces_insert_own on public.workspaces
  for insert to authenticated
  with check (owner_id = (select auth.uid())::text and is_demo = false);

-- warrants
create policy warrants_select on public.warrants
  for select to anon, authenticated
  using (exists (
    select 1 from public.workspaces w
     where w.id = workspace_id
       and (w.is_demo or w.owner_id = (select auth.uid())::text)
  ));

create policy warrants_insert_own on public.warrants
  for insert to authenticated
  with check (exists (
    select 1 from public.workspaces w
     where w.id = workspace_id
       and w.owner_id = (select auth.uid())::text
  ));

create policy warrants_update_own on public.warrants
  for update to authenticated
  using (exists (
    select 1 from public.workspaces w
     where w.id = workspace_id
       and w.owner_id = (select auth.uid())::text
  ))
  with check (exists (
    select 1 from public.workspaces w
     where w.id = workspace_id
       and w.owner_id = (select auth.uid())::text
  ));

create policy warrants_delete_own on public.warrants
  for delete to authenticated
  using (exists (
    select 1 from public.workspaces w
     where w.id = workspace_id
       and w.owner_id = (select auth.uid())::text
  ));

-- ledger_entries: SELECT only (no INSERT / UPDATE / DELETE policy exists,
-- and no grant either — the gate function is the only writer)
create policy ledger_entries_select on public.ledger_entries
  for select to anon, authenticated
  using (exists (
    select 1 from public.workspaces w
     where w.id = workspace_id
       and (w.is_demo or w.owner_id = (select auth.uid())::text)
  ));

-- ---------------------------------------------------------------------------
-- 8. Grants
-- ---------------------------------------------------------------------------

revoke all on public.workspaces, public.warrants, public.ledger_entries from public;
revoke insert, update, delete on public.ledger_entries from anon, authenticated;

grant select on public.workspaces, public.warrants, public.ledger_entries to anon, authenticated;
grant insert on public.workspaces to authenticated;
grant insert, update, delete on public.warrants to authenticated;

revoke all on function public.evaluate_action(uuid, text, integer, text) from public;
revoke all on function public.revoke_warrant(uuid) from public;
revoke all on function public.verify_chain(uuid) from public;
revoke all on function public.reset_demo_workspace() from public;

grant execute on function public.evaluate_action(uuid, text, integer, text) to anon, authenticated;
grant execute on function public.revoke_warrant(uuid) to anon, authenticated;
grant execute on function public.verify_chain(uuid) to anon, authenticated;
grant execute on function public.reset_demo_workspace() to anon, authenticated;


-- ---------------------------------------------------------------------------
-- 8b. Seed — the public sample workspace (reference data, applied by deploy
--     because deploy never runs seed.sql).
-- ---------------------------------------------------------------------------

-- ============================================================================
-- Warrant — seed.sql
--
-- One public demo workspace ("Harbor Street Studio (sample)"), three warrants,
-- and three opening gate calls that build the first receipts of the chain:
--
--   R-000001  Support Bot  issue_refund  $40   ALLOW  OK
--   R-000002  Support Bot  issue_refund  $250  DENY   OVER_PER_ACTION_CAP
--   R-000003  Inbox Triage send_email    $0    DENY   WARRANT_REVOKED
--
-- All names, customers and companies here are fictional.
-- The ids are fixed so the frontend and the tests can address them.
-- ============================================================================


insert into public.workspaces (id, name, is_demo)
values ('11111111-1111-4111-8111-111111111111', 'Harbor Street Studio (sample)', true)
on conflict (id) do nothing;

insert into public.warrants (
  id, workspace_id, agent_name, purpose, allowed_tools,
  per_action_cap_cents, per_day_cap_cents, expires_at, status, granted_by, revoked_at
) values
(
  'aaaa0000-0000-4000-8000-000000000001',
  '11111111-1111-4111-8111-111111111111',
  'Support Bot',
  'Answer customer emails and issue refunds within policy.',
  array['issue_refund', 'send_email'],
  20000, 50000, now() + interval '14 days', 'active', 'WooKyu', null
),
(
  'bbbb0000-0000-4000-8000-000000000002',
  '11111111-1111-4111-8111-111111111111',
  'Billing Bot',
  'Pay vendor invoices that arrive by email.',
  array['pay_invoice'],
  15000, 15000, now() + interval '3 days', 'active', 'WooKyu', null
),
(
  'cccc0000-0000-4000-8000-000000000003',
  '11111111-1111-4111-8111-111111111111',
  'Inbox Triage',
  'Triage the shared inbox (example of a revoked warrant).',
  array['send_email'],
  0, 0, now() + interval '7 days', 'revoked', 'WooKyu', now() - interval '2 days'
)
on conflict (id) do nothing;

-- Opening receipts: go through the real gate so the hash chain is genuine.
select * from public.evaluate_action('aaaa0000-0000-4000-8000-000000000001', 'issue_refund', 4000, 'customer #1042');
select * from public.evaluate_action('aaaa0000-0000-4000-8000-000000000001', 'issue_refund', 25000, 'customer #1088');
select * from public.evaluate_action('cccc0000-0000-4000-8000-000000000003', 'send_email', 0, 'shared inbox');


-- ---------------------------------------------------------------------------
-- 9. simulate_tamper_demo() — the "Simulate tampering" button, demo only.
--    Edits ONE row of the PUBLIC sample workspace the way someone with direct
--    table access would (amount changed, hash NOT recomputed), so verify_chain()
--    catches it. It cannot touch any non-demo workspace, and anon still has no
--    INSERT/UPDATE/DELETE grant on ledger_entries — the only way a client can
--    change a row is this demo-only function, and only inside is_demo rows.
-- ---------------------------------------------------------------------------

create or replace function public.simulate_tamper_demo()
returns table (
  receipt_no       text,
  old_amount_cents integer,
  new_amount_cents integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws  uuid;
  v_row public.ledger_entries%rowtype;
begin
  select ws.id into v_ws from public.workspaces ws where ws.is_demo limit 1;
  if v_ws is null then
    return query select null::text, null::integer, null::integer;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('warrant_ledger:' || v_ws::text));

  -- first gate-decision receipt of the sample workspace (R-000001)
  select * into v_row
    from public.ledger_entries le
   where le.workspace_id = v_ws
     and le.tool not like 'warrant.%'
   order by le.id asc
   limit 1
   for update;

  if v_row.id is null then
    return query select null::text, null::integer, null::integer;
    return;
  end if;

  update public.ledger_entries le
     set amount_cents = le.amount_cents + 100
   where le.id = v_row.id;

  return query select v_row.receipt_no, v_row.amount_cents, v_row.amount_cents + 100;
end;
$$;

revoke all on function public.simulate_tamper_demo() from public;
grant execute on function public.simulate_tamper_demo() to anon, authenticated;
