// app.js — Warrant demo UI (vanilla ES modules, no build step).
// Talks only to the backend seam in api.js.

import { LocalBackend, createBackend } from './api.js';
import { TOOL_CATALOG, REASON_CODES, DECISION_ORDER } from './gate-engine.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const usd = (cents) => {
  const n = Number(cents ?? 0);
  const v = Math.abs(n) / 100;
  const whole = Number.isInteger(v);
  return `${n < 0 ? '-$' : '$'}${v.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
};

const fmtKst = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Seoul', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
  return `${parts} KST`;
};

const shortHash = (h) => (h ? `${h.slice(0, 12)}…` : '—');

// createBackend() returns AmplifyBackend when the deployment injected
// dist/config.js (live AWS Amplify Gen 3 backend) and the in-browser
// LocalBackend simulator otherwise.
let backend = createBackend();

const state = {
  route: 'gate',
  ledgerFilter: 'all',
  verify: null,          // { result, tampered, receipt }
  editingWarrantId: null,
};

/* ------------------------------------------------------------------ theme */

function currentTheme() {
  return document.documentElement.dataset.theme
    || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
function syncThemeButton() {
  const dark = currentTheme() === 'dark';
  const btn = $('#theme-toggle');
  btn.textContent = dark ? 'Light' : 'Dark';
  btn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
}
function initTheme() {
  const saved = localStorage.getItem('warrant-theme');
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved;
  syncThemeButton();
  $('#theme-toggle').addEventListener('click', () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('warrant-theme', next);
    syncThemeButton();
  });
}

/* ------------------------------------------------------------------ routing */

function applyRoute() {
  const hash = location.hash || '#/';
  state.route = hash.startsWith('#/warrants') ? 'warrants' : hash.startsWith('#/ledger') ? 'ledger' : 'gate';
  for (const view of ['gate', 'warrants', 'ledger']) {
    $(`#view-${view}`).hidden = view !== state.route;
  }
  $$('.tabs a').forEach((a) => {
    if (a.dataset.nav === state.route) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  renderAll();
  window.scrollTo({ top: 0 });
}

/* ------------------------------------------------------------------ toast */

let toastTimer = null;
function showToast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
}

/* ------------------------------------------------------------------ gate console */

function warrantStatus(w, now = new Date()) {
  if (w.status === 'revoked') return 'revoked';
  if (now.getTime() >= new Date(w.expiresAt).getTime()) return 'expired';
  return 'active';
}

function statusPill(w) {
  const st = warrantStatus(w);
  if (st === 'active') return '<span class="pill allow">● Active</span>';
  if (st === 'revoked') return '<span class="pill deny">⛔ Revoked</span>';
  return '<span class="pill neutral">◌ Expired</span>';
}

function syncGateForm() {
  const sel = $('#gate-warrant');
  const warrants = backend.listWarrants();
  const prev = sel.value;
  sel.innerHTML = warrants.map((w) => {
    const st = warrantStatus(w);
    return `<option value="${w.id}">${esc(w.agentName)} — ${st}</option>`;
  }).join('');
  if (prev && warrants.some((w) => w.id === prev)) sel.value = prev;
  syncToolSelect();
}

function syncToolSelect() {
  const warrant = backend.listWarrants().find((w) => w.id === $('#gate-warrant').value);
  const toolSel = $('#gate-tool');
  const prev = toolSel.value;
  toolSel.innerHTML = TOOL_CATALOG.map((t) => {
    const granted = warrant && warrant.allowedTools.includes(t.id);
    return `<option value="${t.id}">${esc(t.id)}${granted ? '' : ' — not on this warrant'}</option>`;
  }).join('');
  if (prev && TOOL_CATALOG.some((t) => t.id === prev)) toolSel.value = prev;
}

function verdictCopy(result, warrant, input) {
  const amt = usd(input.amountCents ?? 0);
  const tool = input.tool;
  switch (result.reasonCode) {
    case 'OK':
      return {
        title: `${warrant.agentName} was allowed to call ${tool}${input.amountCents > 0 ? ` for ${amt}` : ''} — inside its warrant.`,
        desc: `Receipt ${result.receiptNo} was appended to the ledger and chained to the one before it. Remaining today: ${usd(result.remainingTodayCents)}.`,
      };
    case 'OVER_PER_ACTION_CAP':
      return {
        title: `${amt} is over the per-action cap of ${usd(warrant.perActionCapCents)}.`,
        desc: `Refused — and still recorded as receipt ${result.receiptNo}. A refusal is evidence too.`,
      };
    case 'OVER_DAILY_CAP':
      return {
        title: `Today’s spend plus ${amt} would pass the daily cap of ${usd(warrant.perDayCapCents)}.`,
        desc: `Only ${usd(result.remainingTodayCents)} remains on this warrant today. The attempt is receipt ${result.receiptNo}.`,
      };
    case 'WARRANT_REVOKED':
      return {
        title: `The warrant for ${warrant.agentName} was revoked — every later call is refused.`,
        desc: `The gate stops the agent even if its prompt insists. Recorded as receipt ${result.receiptNo}.`,
      };
    case 'WARRANT_EXPIRED':
      return {
        title: `This warrant expired on ${fmtKst(warrant.expiresAt)}.`,
        desc: `Time is part of the authority. Recorded as receipt ${result.receiptNo}.`,
      };
    case 'TOOL_NOT_GRANTED':
      return {
        title: `${tool} is not on this warrant.`,
        desc: `Allowed tools: ${warrant.allowedTools.map((t) => `<code>${esc(t)}</code>`).join(', ') || 'none'}. Recorded as receipt ${result.receiptNo}.`,
      };
    case 'INVALID_AMOUNT':
      return {
        title: 'The amount is missing or negative.',
        desc: `The gate will not reason about an invalid number. Recorded as receipt ${result.receiptNo}.`,
      };
    default:
      return { title: 'No warrant — nothing recorded.', desc: REASON_CODES[result.reasonCode] || '' };
  }
}

function renderVerdict(result, input) {
  const box = $('#verdict');
  const warrant = backend.listWarrants().find((w) => w.id === input.warrantId);
  if (!warrant) {
    box.hidden = false;
    box.innerHTML = `<div class="verdict-card denied">
      <div class="verdict-head"><span class="verdict-badge">⛔ DENIED</span><span class="verdict-reason">${esc(result.reasonCode)}</span></div>
      <p class="verdict-title">Unknown warrant.</p>
      <p class="verdict-desc">${esc(REASON_CODES.UNKNOWN_WARRANT)}</p>
    </div>`;
    return;
  }
  const allowed = result.decision === 'ALLOW';
  const copy = verdictCopy(result, warrant, input);
  box.hidden = false;
  box.innerHTML = `<div class="verdict-card ${allowed ? 'allowed' : 'denied'}">
    <div class="verdict-head">
      <span class="verdict-badge">${allowed ? '✓ ALLOWED' : '⛔ DENIED'}</span>
      <span class="verdict-reason">${esc(result.reasonCode)}</span>
    </div>
    <p class="verdict-title">${copy.title}</p>
    <p class="verdict-desc">${copy.desc}</p>
    <dl class="verdict-meta">
      <div><dt>Receipt</dt><dd class="mono">${esc(result.receiptNo)}</dd></div>
      <div><dt>Entry hash</dt><dd class="mono" title="${esc(result.entryHash || '')}">${esc(shortHash(result.entryHash))}</dd></div>
      <div><dt>Remaining today</dt><dd>${usd(result.remainingTodayCents)}</dd></div>
      <div><dt>Recorded</dt><dd>${fmtKst(result.occurredAt)}</dd></div>
    </dl>
    <div class="verdict-actions">
      <a class="btn ghost sm" href="#/ledger">See it in the ledger →</a>
    </div>
  </div>`;
}

async function askGate() {
  const errBox = $('#gate-error');
  errBox.hidden = true;

  const warrantId = $('#gate-warrant').value;
  const tool = $('#gate-tool').value;
  const rawAmount = $('#gate-amount').value.trim();
  const counterparty = $('#gate-counterparty').value.trim();

  let amountCents = null;
  if (rawAmount !== '') {
    const n = Number(rawAmount);
    if (Number.isNaN(n)) {
      errBox.textContent = 'Amount must be a number, for example 40 or 250.50.';
      errBox.hidden = false;
      return;
    }
    amountCents = Math.round(n * 100);
  }

  const input = { warrantId, tool, amountCents, counterparty };
  let result;
  try {
    result = await backend.evaluateAction(input);
  } catch (err) {
    errBox.textContent = `The gate could not be reached: ${err.message}`;
    errBox.hidden = false;
    return;
  }
  renderVerdict(result, input);
  if (state.verify) state.verify.result = await backend.verifyChain();
  renderRecent();
  renderWarrants();
  renderLedger();
}

function renderRecent() {
  const entries = backend.listLedger().slice(-5).reverse();
  const box = $('#recent-list');
  if (!entries.length) {
    box.innerHTML = '<div class="empty-state">No decisions yet. Ask the gate above.</div>';
    return;
  }
  box.innerHTML = entries.map((e) => {
    const control = e.tool.startsWith('warrant.');
    const pill = control
      ? '<span class="pill control">◆ CONTROL</span>'
      : e.decision === 'ALLOW'
        ? '<span class="pill allow">✓ ALLOW</span>'
        : '<span class="pill deny">⛔ DENY</span>';
    return `<div class="recent-row">
      ${pill}
      <span class="r-agent">${esc(e.agentName)}</span>
      <span class="r-tool">${esc(e.tool)}${e.counterparty ? ` · ${esc(e.counterparty)}` : ''}</span>
      <span class="r-reason">${esc(e.reasonCode)}</span>
      <span class="r-amt">${usd(e.amountCents)}</span>
      <span class="r-rcpt">${esc(e.receiptNo)}</span>
    </div>`;
  }).join('');
}

function runScenario(name) {
  const byAgent = (agent) => backend.listWarrants().find((w) => w.agentName === agent)?.id;
  const presets = {
    allow: { warrantId: byAgent('Support Bot'), tool: 'issue_refund', amount: '40.00', counterparty: 'customer #2001' },
    cap: { warrantId: byAgent('Support Bot'), tool: 'issue_refund', amount: '250.00', counterparty: 'customer #2002' },
    revoked: { warrantId: byAgent('Inbox Triage'), tool: 'send_email', amount: '0', counterparty: 'shared inbox' },
    tool: { warrantId: byAgent('Support Bot'), tool: 'export_customers', amount: '0', counterparty: 'all customers' },
  };
  const preset = presets[name];
  if (!preset || !preset.warrantId) return;

  const sel = $('#gate-warrant');
  sel.value = preset.warrantId;
  syncToolSelect();
  $('#gate-tool').value = preset.tool;
  $('#gate-amount').value = preset.amount;
  $('#gate-counterparty').value = preset.counterparty;
  askGate();
}

/* ------------------------------------------------------------------ warrants */

function warrantSentence(w) {
  const tools = w.allowedTools.length ? w.allowedTools.map((t) => `<code>${esc(t)}</code>`).join(', ') : 'no tools';
  return `<strong>${esc(w.agentName)}</strong> may use ${tools} up to <strong>${usd(w.perActionCapCents)}</strong> per action and <strong>${usd(w.perDayCapCents)}</strong> per day, until <strong>${fmtKst(w.expiresAt)}</strong>. Granted by ${esc(w.grantedBy)}.`;
}

function renderWarrants() {
  const list = backend.listWarrants();
  const box = $('#warrant-list');
  box.innerHTML = list.map((w) => {
    const st = warrantStatus(w);
    const spent = backend.spentToday(w.id);
    const left = Math.max(w.perDayCapCents - spent, 0);
    const revokeBtn = st === 'active'
      ? `<button class="btn danger sm" type="button" data-action="revoke" data-id="${w.id}">Revoke this warrant</button>`
      : `<button class="btn danger sm" type="button" disabled>Revoke this warrant</button>`;
    return `<article class="card warrant-card ${st}" data-warrant="${w.id}" aria-label="Warrant for ${esc(w.agentName)}">
      <div class="warrant-top">
        <div>
          <h3 class="warrant-agent">${esc(w.agentName)}</h3>
          <p class="warrant-purpose">${esc(w.purpose)}</p>
        </div>
        ${statusPill(w)}
      </div>
      <p class="warrant-sentence">${warrantSentence(w)}</p>
      <dl class="warrant-facts">
        <div><dt>Per action</dt><dd>${usd(w.perActionCapCents)}</dd></div>
        <div><dt>Per day</dt><dd>${usd(w.perDayCapCents)}</dd></div>
        <div><dt>Left today</dt><dd>${usd(left)}</dd></div>
      </dl>
      <div class="warrant-actions">
        ${revokeBtn}
        ${backend.canManageWarrants ? `<button class="btn ghost sm" type="button" data-action="edit" data-id="${w.id}">Edit warrant</button>` : ''}
        <button class="btn ghost sm" type="button" data-action="ask" data-id="${w.id}">Ask the gate →</button>
      </div>
    </article>`;
  }).join('');
}

function toLocalInputValue(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

function buildToolChecks() {
  $('#w-tools').innerHTML = TOOL_CATALOG.map((t) => `<label class="tool-check" title="${esc(t.hint)}">
    <input type="checkbox" name="tools" value="${esc(t.id)}"><span>${esc(t.id)}</span>
  </label>`).join('');
}

function resetWarrantForm() {
  state.editingWarrantId = null;
  $('#warrant-form').reset();
  $('#w-granted').value = 'WooKyu';
  $('#w-per-action').value = '100.00';
  $('#w-per-day').value = '300.00';
  $('#w-expires').value = toLocalInputValue(new Date(Date.now() + 7 * 86400000));
  $$('#w-tools input').forEach((i) => { i.checked = false; });
  $('#w-agent').value = '';
  $('#warrant-form-title').textContent = 'New warrant';
  $('#warrant-form-hint').textContent = 'Write one sentence of authority for an agent in this sample workspace.';
  $('#warrant-submit').textContent = 'Issue warrant';
  $('#cancel-edit').hidden = true;
  $('#warrant-error').hidden = true;
}

function startEdit(warrantId) {
  const w = backend.listWarrants().find((x) => x.id === warrantId);
  if (!w) return;
  state.editingWarrantId = warrantId;
  $('#w-agent').value = w.agentName;
  $('#w-purpose').value = w.purpose;
  $('#w-granted').value = w.grantedBy;
  $('#w-per-action').value = (w.perActionCapCents / 100).toFixed(2);
  $('#w-per-day').value = (w.perDayCapCents / 100).toFixed(2);
  $('#w-expires').value = toLocalInputValue(new Date(w.expiresAt));
  $$('#w-tools input').forEach((i) => { i.checked = w.allowedTools.includes(i.value); });
  $('#warrant-form-title').textContent = `Edit warrant — ${w.agentName}`;
  $('#warrant-form-hint').textContent = 'Changes take effect on the very next gate call and are recorded in the ledger.';
  $('#warrant-submit').textContent = 'Save changes';
  $('#cancel-edit').hidden = false;
  $('#warrant-error').hidden = true;
  $('#warrant-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#w-agent').focus({ preventScroll: true });
}

function showWarrantNotice(text, tone = '') {
  const n = $('#warrants-notice');
  n.textContent = text;
  n.className = `notice ${tone}`;
  n.hidden = false;
}

async function submitWarrantForm() {
  const err = $('#warrant-error');
  err.hidden = true;
  const fail = (msg) => { err.textContent = msg; err.hidden = false; };

  const agentName = $('#w-agent').value.trim();
  const purpose = $('#w-purpose').value.trim();
  const grantedBy = $('#w-granted').value.trim() || 'owner';
  const tools = $$('#w-tools input:checked').map((i) => i.value);
  const perActionRaw = $('#w-per-action').value.trim();
  const perDayRaw = $('#w-per-day').value.trim();
  const expiresRaw = $('#w-expires').value;

  if (!agentName) return fail('Agent name is required — for example "Research Bot".');
  if (!tools.length) return fail('Choose at least one tool this agent may call.');
  const perAction = Number(perActionRaw);
  const perDay = Number(perDayRaw);
  if (perActionRaw === '' || Number.isNaN(perAction) || perAction < 0) return fail('Per-action cap must be 0 or more.');
  if (perDayRaw === '' || Number.isNaN(perDay) || perDay < 0) return fail('Per-day cap must be 0 or more.');
  if (Math.round(perDay * 100) < Math.round(perAction * 100)) return fail('The per-day cap should be at least the per-action cap.');
  if (!expiresRaw) return fail('Choose an expiry date and time.');
  const expiresDate = new Date(expiresRaw);
  if (Number.isNaN(expiresDate.getTime())) return fail('Expiry must be a valid date and time.');
  if (!state.editingWarrantId && expiresDate.getTime() <= Date.now()) return fail('Expiry must be in the future.');

  const input = {
    agentName,
    purpose,
    grantedBy,
    allowedTools: tools,
    perActionCapCents: Math.round(perAction * 100),
    perDayCapCents: Math.round(perDay * 100),
    expiresAt: expiresDate.toISOString(),
  };

  if (state.editingWarrantId) {
    const res = await backend.updateWarrant(state.editingWarrantId, input);
    resetWarrantForm();
    if (state.verify) state.verify.result = await backend.verifyChain();
    renderAll();
    showWarrantNotice(`Warrant updated for ${agentName} — recorded as ${res.receiptNo}.`);
    showToast(`Warrant updated — ${res.receiptNo}`);
  } else {
    const res = await backend.createWarrant(input);
    resetWarrantForm();
    if (state.verify) state.verify.result = await backend.verifyChain();
    renderAll();
    showWarrantNotice(`Warrant issued for ${agentName} — recorded as ${res.receiptNo}.`);
    showToast(`Warrant issued — ${res.receiptNo}`);
  }
}

async function revokeWarrant(warrantId) {
  const w = backend.listWarrants().find((x) => x.id === warrantId);
  let res;
  try {
    res = await backend.revokeWarrant(warrantId);
  } catch (err) {
    showToast(`Revoke failed: ${err.message}`);
    return;
  }
  if (res.revoked) {
    showToast(`Warrant revoked — ${res.receiptNo}. The next request will be DENIED (WARRANT_REVOKED).`);
    showWarrantNotice(`${w?.agentName || 'Warrant'} is revoked. Recorded as ${res.receiptNo} — the very next call is refused with WARRANT_REVOKED.`, 'bad');
  }
  if (state.verify) state.verify.result = await backend.verifyChain();
  renderAll();
}

/* ------------------------------------------------------------------ ledger */

function filteredLedger() {
  const all = backend.listLedger();
  if (state.ledgerFilter === 'allowed') return all.filter((e) => e.decision === 'ALLOW' && !e.tool.startsWith('warrant.'));
  if (state.ledgerFilter === 'denied') return all.filter((e) => e.decision === 'DENY');
  if (state.ledgerFilter === 'control') return all.filter((e) => e.tool.startsWith('warrant.'));
  return all;
}

function renderLedger() {
  const all = backend.listLedger();
  const rows = filteredLedger();
  const broken = state.verify && !state.verify.result.ok ? state.verify.result.firstBadReceipt : null;
  const body = $('#ledger-body');

  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="9"><div class="empty-state">No entries match this filter.</div></td></tr>';
  } else {
    body.innerHTML = rows.map((e) => {
      const control = e.tool.startsWith('warrant.');
      const pill = control
        ? '<span class="pill control">◆ CONTROL</span>'
        : e.decision === 'ALLOW'
          ? '<span class="pill allow">✓ ALLOW</span>'
          : '<span class="pill deny">⛔ DENY</span>';
      const cls = [control ? 'control' : '', broken === e.receiptNo ? 'broken' : ''].join(' ').trim();
      return `<tr class="${cls}" data-receipt="${esc(e.receiptNo)}">
        <td class="mono">${esc(e.receiptNo)}</td>
        <td>${fmtKst(e.occurredAt)}</td>
        <td>${esc(e.agentName)}</td>
        <td class="mono">${esc(e.tool)}</td>
        <td class="num">${usd(e.amountCents)}</td>
        <td>${esc(e.counterparty) || '—'}</td>
        <td>${pill}</td>
        <td><code>${esc(e.reasonCode)}</code></td>
        <td class="mono" title="${esc(e.entryHash)}">${esc(e.entryHash.slice(0, 12))}…</td>
      </tr>`;
    }).join('');
  }

  const head = all.length ? all[all.length - 1].entryHash : null;
  $('#ledger-foot').innerHTML = `Showing ${rows.length} of ${all.length} entries · chain head <code title="${esc(head || '')}">${esc(shortHash(head))}</code> · every decision is chained to the one before it.`;
  renderVerifyBanner();
}

function renderVerifyBanner() {
  const banner = $('#verify-banner');
  if (!state.verify) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }
  const r = state.verify.result;
  banner.hidden = false;
  if (r.ok) {
    banner.className = 'verify-banner ok';
    banner.innerHTML = `<span>✓ CHAIN INTACT — ${r.checked} receipt${r.checked === 1 ? '' : 's'} verified · head ${esc(shortHash(r.headHash))}</span>
      <span class="vb-detail">Every entry was re-hashed from GENESIS and matched the next entry’s prev_hash.</span>`;
  } else {
    banner.className = 'verify-banner bad';
    banner.innerHTML = `<span>✗ TAMPER DETECTED — first broken receipt ${esc(r.firstBadReceipt || '—')} · ${esc(r.detail)}</span>
      <span class="vb-detail">${esc(r.message || 'This entry no longer matches its hash.')} The chain verified ${r.checked} receipt${r.checked === 1 ? '' : 's'} before it broke. ${state.verify.tampered ? 'This was the simulated tampering.' : ''}</span>`;
  }
}

async function runVerify() {
  let result;
  try {
    result = await backend.verifyChain();
  } catch (err) {
    showToast(`Verify failed: ${err.message}`);
    return;
  }
  state.verify = { ...(state.verify || {}), result };
  renderAll();
}

async function simulateTampering() {
  let receipt;
  try {
    receipt = await backend.tamperLedger();
  } catch (err) {
    showToast(`Tamper simulation failed: ${err.message}`);
    return;
  }
  if (!receipt) return;
  state.verify = { tampered: true, receipt, result: null };
  showToast(`Simulated tampering: someone edited ${receipt} directly in the table. Verifying the chain now…`);
  await runVerify();
}

function exportCsv() {
  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['receipt_no', 'occurred_at', 'agent', 'tool', 'amount_cents', 'counterparty', 'decision', 'reason_code', 'prev_hash', 'entry_hash'];
  const lines = [header.join(',')];
  for (const e of backend.listLedger()) {
    lines.push([e.receiptNo, e.occurredAt, e.agentName, e.tool, e.amountCents, e.counterparty, e.decision, e.reasonCode, e.prevHash, e.entryHash].map(cell).join(','));
  }
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'warrant-ledger.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Ledger exported as warrant-ledger.csv');
}

/* ------------------------------------------------------------------ reset / all */

async function resetDemo() {
  try {
    await backend.resetDemoWorkspace();
  } catch (err) {
    showToast(`Reset failed: ${err.message}`);
    return;
  }
  state.verify = null;
  state.editingWarrantId = null;
  $('#verdict').hidden = true;
  $('#verdict').innerHTML = '';
  $('#warrants-notice').hidden = true;
  resetWarrantForm();
  renderAll();
  showToast('Sample workspace reset — 3 opening receipts rebuilt and chained.');
}

function renderCodeDictionary() {
  const box = $('#code-dictionary');
  if (!box) return;
  const codes = Object.keys(REASON_CODES).filter((c) => DECISION_ORDER.includes(c) || REASON_CODES[c]);
  box.innerHTML = codes.map((code) => `<div class="code-row"><code>${esc(code)}</code><span>${esc(REASON_CODES[code])}</span></div>`).join('');
}

function renderAll() {
  syncGateForm();
  renderRecent();
  renderWarrants();
  renderLedger();
}

/* ------------------------------------------------------------------ init */

function updateModeBadge() {
  const badge = $('#mode-badge');
  if (badge) {
    if (backend.mode === 'amplify') {
      badge.textContent = 'LIVE · AWS Amplify Gen 3 Postgres';
      badge.classList.add('live');
      badge.title = `The gate runs as PostgreSQL SECURITY DEFINER RPCs in the deployed Amplify Gen 3 backend (${backend.backendUrl}). Every call is a real Data API request.`;
    } else {
      badge.textContent = 'Local simulator';
      badge.classList.remove('live');
      badge.title = 'This build runs the gate in your browser; the SQL is the same';
    }
  }
  const foot = document.querySelector('.footer-inner span');
  if (foot) {
    foot.textContent = backend.mode === 'amplify'
      ? 'Warrant · synthetic sample data (sample/synthetic) · live on AWS Amplify Gen 3 (PostgreSQL gate + tamper-evident hash chain)'
      : 'Warrant · sample data is synthetic (sample/synthetic) · runs in your browser with no account';
  }
}

function applyBackendUi() {
  const owner = backend.canManageWarrants;
  const formCard = $('#warrant-form') ? $('#warrant-form').closest('.form-card') : null;
  const note = $('#owner-only-note');
  if (formCard) formCard.hidden = !owner;
  if (note) note.hidden = owner;
}

async function init() {
  initTheme();
  buildToolChecks();
  renderCodeDictionary();
  resetWarrantForm();

  $('#gate-form').addEventListener('submit', (ev) => { ev.preventDefault(); askGate(); });
  $('#gate-warrant').addEventListener('change', syncToolSelect);

  $('#scenarios').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-scenario]');
    if (btn) runScenario(btn.dataset.scenario);
  });

  $('#warrant-form').addEventListener('submit', (ev) => { ev.preventDefault(); submitWarrantForm(); });
  $('#cancel-edit').addEventListener('click', () => { resetWarrantForm(); renderAll(); });

  $('#ledger-filter').addEventListener('change', (ev) => {
    state.ledgerFilter = ev.target.value;
    renderLedger();
  });

  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'reset') resetDemo();
    else if (action === 'verify') runVerify();
    else if (action === 'tamper') simulateTampering();
    else if (action === 'csv') exportCsv();
    else if (action === 'revoke') revokeWarrant(btn.dataset.id);
    else if (action === 'edit') startEdit(btn.dataset.id);
    else if (action === 'ask') {
      const id = btn.dataset.id;
      location.hash = '#/';
      const sel = $('#gate-warrant');
      sel.value = id;
      syncToolSelect();
      $('#gate-amount').focus();
    }
  });

  window.addEventListener('hashchange', applyRoute);

  // Load the live backend snapshot (no-op for the in-browser simulator).
  // If the deployed backend cannot be reached the page still works in
  // simulator mode instead of showing an empty console.
  if (backend.mode === 'amplify') {
    try {
      await backend.init();
    } catch (err) {
      console.warn('Live backend unreachable — falling back to the browser simulator:', err);
      backend = new LocalBackend();
      showToast(`Live backend unreachable (${err.message}) — showing the local simulator instead.`);
    }
  }

  updateModeBadge();
  applyBackendUi();
  applyRoute();
}

init();
