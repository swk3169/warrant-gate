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

begin;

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

commit;
