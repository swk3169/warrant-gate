// UI smoke test — runs the static frontend over a throwaway local HTTP server
// and drives the whole demo loop with a headless browser.
//
//   npm i -D playwright && npx playwright install chromium
//   node tests/ui_test.mjs
//
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', 'frontend');
const shotsDir = process.env.WARRANT_SHOTS || join(here, '..', 'docs', 'screenshots');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

const server = http.createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^([/\\])+/, '');
    const file = join(root, rel);
    if (!file.startsWith(root)) throw new Error('forbidden');
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}/`;

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });

await page.goto(base, { waitUntil: 'networkidle' });

// --- initial state ---------------------------------------------------------
check('title is the hook', (await page.title()).includes('A warrant is a gate'), await page.title());
check('hero headline present', (await page.locator('h1').first().innerText()).includes('A prompt is a suggestion'));
check('recent list shows 3 seeded receipts', (await page.locator('#recent-list .recent-row').count()) === 3);
check('warrant select has 3 warrants', (await page.locator('#gate-warrant option').count()) === 3);
await page.screenshot({ path: join(shotsDir, '01-gate-console.png'), fullPage: true });

// --- scenario 1: ALLOW -----------------------------------------------------
await page.click('[data-scenario="allow"]');
await page.waitForSelector('.verdict-card');
let verdict = await page.locator('.verdict-card').innerText();
check('scenario allow -> ALLOWED / OK / R-000004',
  verdict.includes('ALLOWED') && verdict.includes('OK') && verdict.includes('R-000004'),
  verdict.split('\n').slice(0, 3).join(' | '));
await page.screenshot({ path: join(shotsDir, '02-allow-verdict.png'), fullPage: true });

// --- scenario 2: OVER_PER_ACTION_CAP --------------------------------------
await page.click('[data-scenario="cap"]');
verdict = await page.locator('.verdict-card').innerText();
check('scenario cap -> DENIED / OVER_PER_ACTION_CAP / R-000005',
  verdict.includes('DENIED') && verdict.includes('OVER_PER_ACTION_CAP') && verdict.includes('R-000005'),
  verdict.split('\n').slice(0, 3).join(' | '));

// --- scenario 3: revoked ---------------------------------------------------
await page.click('[data-scenario="revoked"]');
verdict = await page.locator('.verdict-card').innerText();
check('scenario revoked -> DENIED / WARRANT_REVOKED',
  verdict.includes('DENIED') && verdict.includes('WARRANT_REVOKED'),
  verdict.split('\n').slice(0, 3).join(' | '));

// --- scenario 4: tool not granted -----------------------------------------
await page.click('[data-scenario="tool"]');
verdict = await page.locator('.verdict-card').innerText();
check('scenario tool -> DENIED / TOOL_NOT_GRANTED',
  verdict.includes('DENIED') && verdict.includes('TOOL_NOT_GRANTED'));

// --- empty amount -> INVALID_AMOUNT ----------------------------------------
await page.selectOption('#gate-tool', 'issue_refund');
await page.fill('#gate-amount', '');
await page.click('#ask-btn');
const invalidCheck = await page.locator('.verdict-card').innerText();
check('empty amount on a valid warrant+tool -> DENIED INVALID_AMOUNT',
  invalidCheck.includes('DENIED') && invalidCheck.includes('INVALID_AMOUNT'),
  invalidCheck.split('\n').slice(0, 2).join(' | '));

// --- warrants page: revoke Billing Bot ------------------------------------
await page.goto(base + '#/warrants', { waitUntil: 'networkidle' });
check('warrants page lists 3 warrants', (await page.locator('#warrant-list .warrant-card').count()) === 3);
await page.screenshot({ path: join(shotsDir, '03-warrants.png'), fullPage: true });

const billingCard = page.locator('.warrant-card', { hasText: 'Billing Bot' });
await billingCard.getByRole('button', { name: 'Revoke this warrant' }).click();
await page.waitForTimeout(100);
const billingText = await billingCard.innerText();
check('Billing Bot is revoked after clicking Revoke', billingText.includes('Revoked'), billingText.split('\n').slice(0, 2).join(' | '));

// next call on Billing Bot must be DENIED WARRANT_REVOKED
await page.goto(base + '#/', { waitUntil: 'networkidle' });
const billingId = await page.locator('#gate-warrant option', { hasText: 'Billing Bot' }).getAttribute('value');
await page.selectOption('#gate-warrant', billingId);
await page.selectOption('#gate-tool', 'pay_invoice');
await page.fill('#gate-amount', '50');
await page.fill('#gate-counterparty', 'vendor #77');
await page.click('#ask-btn');
verdict = await page.locator('.verdict-card').innerText();
check('call after revoke -> DENIED / WARRANT_REVOKED',
  verdict.includes('DENIED') && verdict.includes('WARRANT_REVOKED'),
  verdict.split('\n').slice(0, 2).join(' | '));

// --- ledger page: verify → tamper → verify → reset -------------------------
await page.goto(base + '#/ledger', { waitUntil: 'networkidle' });
const beforeRows = await page.locator('#ledger-body tr').count();
check('ledger shows all receipts so far', beforeRows >= 8, `${beforeRows} rows`);

await page.click('[data-action="verify"]');
await page.waitForSelector('#verify-banner.ok');
let banner = await page.locator('#verify-banner').innerText();
check('Verify chain -> CHAIN INTACT', banner.includes('CHAIN INTACT') && banner.includes(String(beforeRows)), banner.split('\n')[0]);
await page.screenshot({ path: join(shotsDir, '04-ledger-verified.png'), fullPage: true });

await page.click('[data-action="tamper"]');
await page.waitForSelector('#verify-banner.bad');
banner = await page.locator('#verify-banner').innerText();
check('Simulate tampering -> TAMPER DETECTED (red alert)',
  banner.includes('TAMPER DETECTED') && banner.includes('R-000001') && banner.includes('ENTRY_HASH_MISMATCH'),
  banner.split('\n')[0]);
check('broken row is highlighted in the table', (await page.locator('#ledger-body tr.broken').count()) === 1);
await page.screenshot({ path: join(shotsDir, '05-ledger-tampered.png'), fullPage: true });

// filter denied
await page.selectOption('#ledger-filter', 'denied');
const deniedRows = await page.locator('#ledger-body tr').count();
check('ledger filter "Denied" narrows the table', deniedRows > 0 && deniedRows < beforeRows, `${deniedRows} denied rows`);
await page.selectOption('#ledger-filter', 'all');

// CSV export
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.click('[data-action="csv"]'),
]);
check('Export CSV downloads warrant-ledger.csv', download.suggestedFilename() === 'warrant-ledger.csv', download.suggestedFilename());

// reset sample workspace
await page.click('#view-ledger [data-action="reset"]');
await page.waitForTimeout(150);
const afterReset = await page.locator('#ledger-body tr').count();
check('Reset sample workspace restores 3 seeded receipts', afterReset === 3, `${afterReset} rows`);
check('verify banner cleared after reset', await page.locator('#verify-banner').isHidden());

await page.click('[data-action="verify"]');
await page.waitForSelector('#verify-banner.ok');
banner = await page.locator('#verify-banner').innerText();
check('Verify chain after reset -> CHAIN INTACT over 3', banner.includes('CHAIN INTACT') && banner.includes('3'));

// --- issue a new warrant, ask the gate, edit it ----------------------------
await page.goto(base + '#/warrants', { waitUntil: 'networkidle' });
await page.fill('#w-agent', 'Research Bot');
await page.fill('#w-purpose', 'Email weekly research notes');
await page.check('#w-tools input[value="send_email"]');
await page.fill('#w-per-action', '0');
await page.fill('#w-per-day', '0');
await page.click('#warrant-submit');
await page.waitForTimeout(150);
check('new warrant issued (4 cards)', (await page.locator('#warrant-list .warrant-card').count()) === 4);
let wrappers = await page.locator('#warrants-notice').innerText();
check('issue notice mentions the receipt', /Warrant issued for Research Bot — recorded as R-\d{6}/.test(wrappers), wrappers);

await page.goto(base + '#/', { waitUntil: 'networkidle' });
const researchId = await page.locator('#gate-warrant option', { hasText: 'Research Bot' }).getAttribute('value');
await page.selectOption('#gate-warrant', researchId);
await page.selectOption('#gate-tool', 'send_email');
await page.fill('#gate-amount', '0');
await page.click('#ask-btn');
verdict = await page.locator('.verdict-card').innerText();
check('new warrant allows send_email', verdict.includes('ALLOWED') && verdict.includes('OK'));

await page.goto(base + '#/warrants', { waitUntil: 'networkidle' });
await page.locator('.warrant-card', { hasText: 'Research Bot' }).getByRole('button', { name: 'Edit warrant' }).click();
await page.uncheck('#w-tools input[value="send_email"]');
await page.check('#w-tools input[value="export_customers"]');
await page.click('#warrant-submit');
await page.waitForTimeout(150);
wrappers = await page.locator('#warrants-notice').innerText();
check('edit notice mentions the receipt', /Warrant updated for Research Bot — recorded as R-\d{6}/.test(wrappers), wrappers);

await page.goto(base + '#/', { waitUntil: 'networkidle' });
await page.selectOption('#gate-warrant', researchId);
await page.selectOption('#gate-tool', 'send_email');
await page.fill('#gate-amount', '0');
await page.click('#ask-btn');
verdict = await page.locator('.verdict-card').innerText();
check('edit takes effect on the next call -> DENIED TOOL_NOT_GRANTED', verdict.includes('DENIED') && verdict.includes('TOOL_NOT_GRANTED'));

// --- theme toggle + mobile viewport ---------------------------------------
await page.click('#theme-toggle');
const theme = await page.evaluate(() => document.documentElement.dataset.theme);
check('theme toggle switches theme', theme === 'dark' || theme === 'light', String(theme));
await page.goto(base + '#/', { waitUntil: 'networkidle' });
await page.screenshot({ path: join(shotsDir, '06-dark-theme.png'), fullPage: true });

await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(100);
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('mobile 390px: no horizontal page overflow', overflow <= 1, `overflow ${overflow}px`);
await page.screenshot({ path: join(shotsDir, '07-mobile.png'), fullPage: true });

check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' ; '));

await browser.close();
server.close();

const failed = results.filter((r) => !r.cond);
console.log(`\n${failed.length ? 'UI TESTS FAILED' : 'ALL UI CHECKS PASSED'} — ${results.length - failed.length}/${results.length}`);
process.exitCode = failed.length ? 1 : 0;
