#!/usr/bin/env node
// Apply the DEPLOYED migration (migrations/<timestamp>_*.sql) on PGlite —
// the exact file `aws amplifygen3 deploy` applies — and exercise the public
// sample-workspace loop: verify → simulate tamper → verify (broken) → reset →
// verify (intact) → ALLOW → OVER_PER_ACTION_CAP → WARRANT_REVOKED →
// TOOL_NOT_GRANTED. Local harness only emulates roles + auth.uid().
//
//   npm run test:migration
//
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const migDir = join(root, 'migrations');
const files = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();

const db = new PGlite();
let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures += 1;
};

const WS = '11111111-1111-4111-8111-111111111111';
const SUPPORT = 'aaaa0000-0000-4000-8000-000000000001';
const TRIAGE = 'cccc0000-0000-4000-8000-000000000003';

try {
  await db.exec(readFileSync(join(root, 'sql/local_harness.sql'), 'utf8'));
  for (const f of files) {
    await db.exec(readFileSync(join(migDir, f), 'utf8'));
    console.log(`ok  applied ${f}`);
  }

  const q = async (sql) => (await db.query(sql)).rows;

  let r = await q(`select * from public.verify_chain('${WS}')`);
  check(`seed chain intact (checked=${r[0].checked})`, r[0].ok === true && r[0].checked === 3);

  r = await q('select * from public.simulate_tamper_demo()');
  check(`tamper edited ${r[0].receipt_no} $${r[0].old_amount_cents} -> $${r[0].new_amount_cents}`,
    r[0].receipt_no === 'R-000001' && r[0].new_amount_cents === r[0].old_amount_cents + 100);

  r = await q(`select * from public.verify_chain('${WS}')`);
  check(`verify_chain detects tamper (first_bad_receipt=${r[0].first_bad_receipt})`,
    r[0].ok === false && r[0].first_bad_receipt === 'R-000001');

  r = await q('select * from public.reset_demo_workspace()');
  check(`reset rebuilt the chain (checked=${r[0].checked})`, r[0].reset === true && r[0].checked === 3);

  r = await q(`select * from public.verify_chain('${WS}')`);
  check('chain intact after reset', r[0].ok === true);

  r = await q(`select * from public.evaluate_action('${SUPPORT}', 'issue_refund', 4000, 'customer #2001')`);
  check(`ALLOW OK ${r[0].receipt_no}`, r[0].decision === 'ALLOW' && r[0].reason_code === 'OK');

  r = await q(`select * from public.evaluate_action('${SUPPORT}', 'issue_refund', 25000, 'customer #2002')`);
  check(`DENY OVER_PER_ACTION_CAP ${r[0].receipt_no}`,
    r[0].decision === 'DENY' && r[0].reason_code === 'OVER_PER_ACTION_CAP');

  r = await q(`select * from public.evaluate_action('${TRIAGE}', 'send_email', 0, 'shared inbox')`);
  check(`DENY WARRANT_REVOKED ${r[0].receipt_no}`,
    r[0].decision === 'DENY' && r[0].reason_code === 'WARRANT_REVOKED');

  r = await q(`select * from public.evaluate_action('${SUPPORT}', 'export_customers', 0, 'all customers')`);
  check(`DENY TOOL_NOT_GRANTED ${r[0].receipt_no}`,
    r[0].decision === 'DENY' && r[0].reason_code === 'TOOL_NOT_GRANTED');

  r = await q('select * from public.revoke_warrant(\'bbbb0000-0000-4000-8000-000000000002\')');
  check('revoke_warrant works', r[0].revoked === true);

  r = await q(`select * from public.verify_chain('${WS}')`);
  check(`chain intact after full loop (checked=${r[0].checked})`, r[0].ok === true);

  // anon still cannot write the ledger directly
  let denied = false;
  try {
    await db.exec('set role anon');
    await db.exec(`insert into public.ledger_entries (workspace_id, agent_name, tool, decision, reason_code, receipt_no, occurred_at, prev_hash, entry_hash)
      values ('${WS}', 'x', 'x', 'ALLOW', 'OK', 'R-999999', now(), 'GENESIS', 'x')`);
  } catch (e) {
    denied = /permission denied/i.test(e.message);
  } finally {
    await db.exec('reset role');
  }
  check('anon direct INSERT into ledger_entries is denied', denied);

  console.log(failures ? `\n${failures} FAILED` : '\nMIGRATION TEST PASSED');
  if (failures) process.exitCode = 1;
} catch (err) {
  console.error('MIGRATION TEST ERROR:', err.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
