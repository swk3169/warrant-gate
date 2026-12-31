-- ============================================================================
-- Warrant — tamper.sql   (manual demo of tamper detection)
--
-- Run as the table owner / service role AFTER a deployment, when you want to
-- show what happens when somebody edits the ledger directly:
--
--   psql "$DATABASE_URL" -f sql/tamper.sql
--
-- It changes a single character of one allowed refund, then prints the result
-- of verify_chain(). Expected:
--   ok = false, first_bad_receipt = 'R-000001', detail = 'ENTRY_HASH_MISMATCH…'
--
-- Restore the clean sample workspace afterwards:
--   select * from public.reset_demo_workspace();
-- ============================================================================

begin;

-- What an attacker with table access might do: quietly shrink a refund.
update public.ledger_entries
   set amount_cents = amount_cents - 500
 where workspace_id = '11111111-1111-4111-8111-111111111111'
   and receipt_no = 'R-000001';

-- The row looks completely normal in a plain SELECT …
select receipt_no, agent_name, tool, amount_cents, decision, reason_code
  from public.ledger_entries
 where workspace_id = '11111111-1111-4111-8111-111111111111'
 order by id;

-- … but the chain cannot lie.
select * from public.verify_chain('11111111-1111-4111-8111-111111111111');

-- Uncomment to repair (service role):
-- select * from public.reset_demo_workspace();

commit;
