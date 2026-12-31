// gate-engine.js — the browser simulator of the PostgreSQL gate.
//
// This is a faithful JS mirror of sql/schema.sql:
//   evaluate_action(), revoke_warrant(), verify_chain(), reset_demo_workspace()
// and of the canonical hash formula in public.ledger_hash().
// It exists so the demo runs with zero backend, zero sign-in and zero cost.
// The production path calls the same functions on Amplify Gen 3 Postgres via
// backend.rpc(...) — see api.js.

import { sha256Hex } from './sha256.js';

export const GENESIS = 'GENESIS';

export const DEMO_WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';

export const TOOL_CATALOG = [
  { id: 'issue_refund', label: 'issue_refund', hint: 'Refund a customer' },
  { id: 'send_email', label: 'send_email', hint: 'Send an email' },
  { id: 'pay_invoice', label: 'pay_invoice', hint: 'Pay a vendor invoice' },
  { id: 'export_customers', label: 'export_customers', hint: 'Export customer data' },
];

export const REASON_CODES = {
  OK: 'Within the warrant.',
  UNKNOWN_WARRANT: 'No warrant exists with that id — nothing was recorded.',
  NOT_YOURS: 'That warrant belongs to a workspace you cannot see — nothing was recorded.',
  WARRANT_REVOKED: 'The owner revoked this warrant. Every later call is refused.',
  WARRANT_EXPIRED: 'The warrant’s expiry time has passed.',
  TOOL_NOT_GRANTED: 'The warrant does not list this tool.',
  INVALID_AMOUNT: 'The amount is missing or negative.',
  OVER_PER_ACTION_CAP: 'The amount is above this warrant’s per-action cap.',
  OVER_DAILY_CAP: 'Today’s allowed spend plus this amount is above the daily cap.',
  REVOKED_BY_OWNER: 'Control event: the owner revoked the warrant.',
  WARRANT_EDITED: 'Control event: the owner changed the warrant’s terms.',
  CREATED_BY_OWNER: 'Control event: the owner issued the warrant.',
};

export const DECISION_ORDER = [
  'UNKNOWN_WARRANT',
  'WARRANT_REVOKED',
  'WARRANT_EXPIRED',
  'TOOL_NOT_GRANTED',
  'INVALID_AMOUNT',
  'OVER_PER_ACTION_CAP',
  'OVER_DAILY_CAP',
  'OK',
];

/** UTC ISO timestamp with 6 fractional digits, like to_char(..., 'US"Z"'). */
export function toIsoUs(date) {
  const iso = date.toISOString(); // 2026-12-31T06:30:00.123Z
  return iso.slice(0, -1) + '000Z';
}

/** SHA-256 chain hash: identical to public.ledger_hash() in sql/schema.sql. */
export function ledgerHash(e) {
  const canonical = [
    e.prevHash || GENESIS,
    e.receiptNo || '',
    e.warrantId || '',
    e.tool || '',
    String(e.amountCents ?? 0),
    e.counterparty || '',
    e.decision || '',
    e.reasonCode || '',
    e.occurredAt || '',
  ].join('|');
  return sha256Hex(canonical);
}

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const rnd = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${rnd()}${rnd()}-${rnd()}-4${rnd().slice(1)}-8${rnd().slice(1)}-${rnd()}${rnd()}${rnd()}`;
}

function dayStartUtc(now) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function spentToday(state, warrantId, now) {
  const start = dayStartUtc(now);
  let sum = 0;
  for (const e of state.ledger) {
    if (e.warrantId !== warrantId) continue;
    if (e.decision !== 'ALLOW') continue;
    if (e.tool.startsWith('warrant.')) continue;
    if (new Date(e.occurredAt).getTime() >= start) sum += e.amountCents;
  }
  return sum;
}

function appendEntry(state, fields, now) {
  const receiptNo = 'R-' + String(state.ledger.length + 1).padStart(6, '0');
  const prevHash = state.ledger.length ? state.ledger[state.ledger.length - 1].entryHash : GENESIS;
  const occurredAt = toIsoUs(now);
  const entry = {
    id: state.ledger.length + 1,
    workspaceId: state.workspace.id,
    warrantId: fields.warrantId ?? null,
    agentName: fields.agentName,
    tool: fields.tool,
    amountCents: fields.amountCents,
    counterparty: fields.counterparty ?? '',
    decision: fields.decision,
    reasonCode: fields.reasonCode,
    payload: fields.payload ?? {},
    receiptNo,
    occurredAt,
    prevHash,
    entryHash: '',
  };
  entry.entryHash = ledgerHash(entry);
  state.ledger.push(entry);
  return entry;
}

/** THE GATE — mirror of public.evaluate_action(). Mutates state.ledger. */
export function evaluateAction(state, input, now = new Date()) {
  const warrantId = input.warrantId || null;
  const tool = input.tool || '';
  const counterparty = input.counterparty || '';
  const amountCents = input.amountCents;

  const w = state.warrants.find((x) => x.id === warrantId);
  if (!w) {
    return {
      decision: 'DENY', reasonCode: 'UNKNOWN_WARRANT', receiptNo: '-', entryHash: null,
      remainingTodayCents: 0, occurredAt: toIsoUs(now),
    };
  }

  let decision = 'ALLOW';
  let reasonCode = 'OK';
  const spent = spentToday(state, w.id, now);
  const amount = amountCents ?? 0;

  if (w.status === 'revoked') {
    decision = 'DENY'; reasonCode = 'WARRANT_REVOKED';
  } else if (now.getTime() >= new Date(w.expiresAt).getTime()) {
    decision = 'DENY'; reasonCode = 'WARRANT_EXPIRED';
  } else if (!tool || !w.allowedTools.includes(tool)) {
    decision = 'DENY'; reasonCode = 'TOOL_NOT_GRANTED';
  } else if (amountCents === null || amountCents === undefined || Number.isNaN(amountCents) || amountCents < 0) {
    decision = 'DENY'; reasonCode = 'INVALID_AMOUNT';
  } else if (amountCents > w.perActionCapCents) {
    decision = 'DENY'; reasonCode = 'OVER_PER_ACTION_CAP';
  } else if (spent + amountCents > w.perDayCapCents) {
    decision = 'DENY'; reasonCode = 'OVER_DAILY_CAP';
  }

  const entry = appendEntry(state, {
    warrantId: w.id,
    agentName: w.agentName,
    tool,
    amountCents: amount,
    counterparty,
    decision,
    reasonCode,
    payload: { agent_name: w.agentName, tool, amount_cents: amount, counterparty, warrant_id: w.id },
  }, now);

  const spentAfter = spent + (decision === 'ALLOW' ? amount : 0);
  return {
    decision,
    reasonCode,
    receiptNo: entry.receiptNo,
    entryHash: entry.entryHash,
    remainingTodayCents: Math.max(w.perDayCapCents - spentAfter, 0),
    occurredAt: entry.occurredAt,
  };
}

/** Mirror of public.revoke_warrant(). Idempotent. */
export function revokeWarrant(state, warrantId, now = new Date()) {
  const w = state.warrants.find((x) => x.id === warrantId);
  if (!w || w.status === 'revoked') return { revoked: false, receiptNo: null, revokedAt: w?.revokedAt ?? null };
  w.status = 'revoked';
  w.revokedAt = toIsoUs(now);
  const entry = appendEntry(state, {
    warrantId: w.id,
    agentName: w.agentName,
    tool: 'warrant.revoke',
    amountCents: 0,
    counterparty: '',
    decision: 'ALLOW',
    reasonCode: 'REVOKED_BY_OWNER',
    payload: { event: 'revoke', warrant_id: w.id, agent_name: w.agentName },
  }, now);
  return { revoked: true, receiptNo: entry.receiptNo, revokedAt: w.revokedAt };
}

/** Issue a new warrant into the demo workspace (simulator). */
export function createWarrant(state, input, now = new Date()) {
  const w = {
    id: newId(),
    workspaceId: state.workspace.id,
    agentName: input.agentName,
    purpose: input.purpose || '',
    allowedTools: [...input.allowedTools],
    perActionCapCents: input.perActionCapCents,
    perDayCapCents: input.perDayCapCents,
    expiresAt: input.expiresAt,
    status: 'active',
    grantedBy: input.grantedBy || 'owner',
    createdAt: toIsoUs(now),
    revokedAt: null,
  };
  state.warrants.push(w);
  const entry = appendEntry(state, {
    warrantId: w.id,
    agentName: w.agentName,
    tool: 'warrant.create',
    amountCents: 0,
    counterparty: '',
    decision: 'ALLOW',
    reasonCode: 'CREATED_BY_OWNER',
    payload: { event: 'create', warrant_id: w.id, agent_name: w.agentName },
  }, now);
  return { warrant: w, receiptNo: entry.receiptNo };
}

/** Edit a warrant in place (simulator: demo workspace edits are allowed locally). */
export function updateWarrant(state, warrantId, input, now = new Date()) {
  const w = state.warrants.find((x) => x.id === warrantId);
  if (!w) return null;
  Object.assign(w, {
    agentName: input.agentName,
    purpose: input.purpose || '',
    allowedTools: [...input.allowedTools],
    perActionCapCents: input.perActionCapCents,
    perDayCapCents: input.perDayCapCents,
    expiresAt: input.expiresAt,
    grantedBy: input.grantedBy || w.grantedBy,
  });
  const entry = appendEntry(state, {
    warrantId: w.id,
    agentName: w.agentName,
    tool: 'warrant.edit',
    amountCents: 0,
    counterparty: '',
    decision: 'ALLOW',
    reasonCode: 'WARRANT_EDITED',
    payload: { event: 'edit', warrant_id: w.id, agent_name: w.agentName },
  }, now);
  return { warrant: w, receiptNo: entry.receiptNo };
}

/** Mirror of public.verify_chain(): recompute from GENESIS through every entry. */
export function verifyChain(state) {
  let prev = GENESIS;
  let checked = 0;
  for (const e of state.ledger) {
    checked += 1;
    if (e.prevHash !== prev) {
      return {
        ok: false, checked, firstBadReceipt: e.receiptNo, detail: 'PREV_HASH_MISMATCH',
        message: 'stored prev_hash does not match the previous entry',
        headHash: prev === GENESIS ? null : prev,
      };
    }
    const expected = ledgerHash({ ...e, prevHash: prev });
    if (e.entryHash !== expected) {
      return {
        ok: false, checked, firstBadReceipt: e.receiptNo, detail: 'ENTRY_HASH_MISMATCH',
        message: 'entry content was modified after it was written',
        headHash: null,
      };
    }
    prev = e.entryHash;
  }
  return {
    ok: true, checked, firstBadReceipt: null, detail: 'Chain intact',
    message: 'Chain intact', headHash: prev === GENESIS ? null : prev,
  };
}

const DEMO_WARRANT_IDS = {
  support: 'aaaa0000-0000-4000-8000-000000000001',
  billing: 'bbbb0000-0000-4000-8000-000000000002',
  triage: 'cccc0000-0000-4000-8000-000000000003',
};

/** Build the seeded demo state and its three opening receipts (mirror of seed.sql). */
export function seedDemoState(now = new Date()) {
  const state = {
    workspace: { id: DEMO_WORKSPACE_ID, name: 'Harbor Street Studio (sample)', isDemo: true },
    warrants: [
      {
        id: DEMO_WARRANT_IDS.support,
        workspaceId: DEMO_WORKSPACE_ID,
        agentName: 'Support Bot',
        purpose: 'Answer customer emails and issue refunds within policy.',
        allowedTools: ['issue_refund', 'send_email'],
        perActionCapCents: 20000,
        perDayCapCents: 50000,
        expiresAt: toIsoUs(new Date(now.getTime() + 14 * 86400000)),
        status: 'active',
        grantedBy: 'WooKyu',
        createdAt: toIsoUs(now),
        revokedAt: null,
      },
      {
        id: DEMO_WARRANT_IDS.billing,
        workspaceId: DEMO_WORKSPACE_ID,
        agentName: 'Billing Bot',
        purpose: 'Pay vendor invoices that arrive by email.',
        allowedTools: ['pay_invoice'],
        perActionCapCents: 15000,
        perDayCapCents: 15000,
        expiresAt: toIsoUs(new Date(now.getTime() + 3 * 86400000)),
        status: 'active',
        grantedBy: 'WooKyu',
        createdAt: toIsoUs(now),
        revokedAt: null,
      },
      {
        id: DEMO_WARRANT_IDS.triage,
        workspaceId: DEMO_WORKSPACE_ID,
        agentName: 'Inbox Triage',
        purpose: 'Triage the shared inbox (example of a revoked warrant).',
        allowedTools: ['send_email'],
        perActionCapCents: 0,
        perDayCapCents: 0,
        expiresAt: toIsoUs(new Date(now.getTime() + 7 * 86400000)),
        status: 'revoked',
        grantedBy: 'WooKyu',
        createdAt: toIsoUs(now),
        revokedAt: toIsoUs(new Date(now.getTime() - 2 * 86400000)),
      },
    ],
    ledger: [],
  };

  evaluateAction(state, { warrantId: DEMO_WARRANT_IDS.support, tool: 'issue_refund', amountCents: 4000, counterparty: 'customer #1042' }, now);
  evaluateAction(state, { warrantId: DEMO_WARRANT_IDS.support, tool: 'issue_refund', amountCents: 25000, counterparty: 'customer #1088' }, now);
  evaluateAction(state, { warrantId: DEMO_WARRANT_IDS.triage, tool: 'send_email', amountCents: 0, counterparty: 'shared inbox' }, now);

  return state;
}

/** Simulator-only: silently edit one ledger row the way a compromised admin would. */
export function tamperLedger(state) {
  const target = state.ledger.find((e) => e.decision === 'ALLOW' && !e.tool.startsWith('warrant.'));
  if (!target) return null;
  target.amountCents = target.amountCents + 100;
  return target.receiptNo;
}

export function workspaceSpentToday(state, warrantId, now = new Date()) {
  return spentToday(state, warrantId, now);
}
