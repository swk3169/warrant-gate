#!/usr/bin/env node
// Run sql/local_harness.sql -> sql/schema.sql -> sql/seed.sql -> sql/test_gate.sql
// against a real PostgreSQL engine compiled to WASM (PGlite), with no server,
// no Docker and no AWS account required.
//
//   npm install            # installs @electric-sql/pglite (devDependency)
//   npm run test:sql
//
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const here = dirname(fileURLToPath(import.meta.url));
const sqlDir = join(here, '..', 'sql');

const db = new PGlite();

const notices = [];
function onNotice(n) {
  notices.push(n);
  const text = n?.message ?? n?.notice ?? String(n);
  if (String(text).startsWith('PASS') || String(text).startsWith('FAIL')) {
    console.log('  ' + text);
  }
}

async function runFile(name, { expectError = false } = {}) {
  const sql = readFileSync(join(sqlDir, name), 'utf8');
  try {
    await db.exec(sql, { onNotice });
    console.log(`ok  ${name}`);
  } catch (err) {
    if (expectError) {
      console.log(`ok  ${name} (rejected as expected: ${err.message.split('\n')[0]})`);
      return;
    }
    console.error(`FAIL ${name}: ${err.message}`);
    throw err;
  }
}

const started = Date.now();
try {
  console.log('Warrant SQL test — PGlite (PostgreSQL WASM)\n');
  await runFile('local_harness.sql');
  await runFile('schema.sql');
  await runFile('seed.sql');

  console.log('\nRunning sql/test_gate.sql (T0–T13)\n');
  await runFile('test_gate.sql');

  // A quick sanity check that the seed state survived the rollback.
  const { rows } = await db.query(
    `select count(*)::int as n,
            (select ok from public.verify_chain('11111111-1111-4111-8111-111111111111') limit 1) as ok
       from public.ledger_entries
      where workspace_id = '11111111-1111-4111-8111-111111111111'`
  );
  console.log(`\npost-test state: ${rows[0].n} seeded receipts, verify_chain.ok = ${rows[0].ok}`);

  const passCount = notices.filter((n) => String(n.message ?? n.notice ?? n).startsWith('PASS')).length;
  console.log(`\nALL SQL TESTS PASSED — ${passCount} assertions in ${((Date.now() - started) / 1000).toFixed(1)}s`);
} catch (err) {
  console.error('\nSQL TESTS FAILED');
  process.exitCode = 1;
} finally {
  await db.close();
}
