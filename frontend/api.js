// api.js — the one seam between the UI and wherever the gate runs.
//
// LocalBackend runs the gate in the browser (gate-engine.js) so the demo needs
// no account, no network and no budget. It mirrors the SQL functions in
// sql/schema.sql one-to-one.
//
// AmplifyBackend is the deployed path: it calls the Amplify Gen 3 backend's
// Data API (`<AMPLIFY_BACKEND_URL>/rest/...`) with the publishable key as
// `apikey` (role `anon`). The gate functions (evaluate_action, revoke_warrant,
// verify_chain, reset_demo_workspace, simulate_tamper_demo) are Postgres
// SECURITY DEFINER RPCs at `/rest/rpc/<name>`; the ledger and warrants are
// read through RLS with `/rest/<table>`. The publishable key cannot INSERT,
// UPDATE or DELETE ledger_entries — only the gate writes receipts.
//
// Which one runs is decided at deploy time: scripts/build_site.mjs writes
// dist/config.js from AMPLIFY_BACKEND_URL + AMPLIFY_BACKEND_PUBLISHABLE_KEY.

import * as engine from './gate-engine.js';

export class LocalBackend {
  constructor(now = new Date()) {
    this.mode = 'simulator';
    this.canManageWarrants = true;
    this.state = engine.seedDemoState(now);
  }

  async init() {}

  getWorkspace() {
    return { ...this.state.workspace };
  }

  listWarrants() {
    return this.state.warrants.map((w) => ({ ...w, allowedTools: [...w.allowedTools] }));
  }

  listLedger() {
    return this.state.ledger.map((e) => ({ ...e }));
  }

  async evaluateAction({ warrantId, tool, amountCents, counterparty }) {
    return engine.evaluateAction(this.state, { warrantId, tool, amountCents, counterparty });
  }

  async revokeWarrant(warrantId) {
    return engine.revokeWarrant(this.state, warrantId);
  }

  async createWarrant(input) {
    return engine.createWarrant(this.state, input);
  }

  async updateWarrant(warrantId, input) {
    return engine.updateWarrant(this.state, warrantId, input);
  }

  async verifyChain() {
    return engine.verifyChain(this.state);
  }

  async resetDemoWorkspace() {
    this.state = engine.seedDemoState(new Date());
    return this.verifyChain();
  }

  // Simulator-only: not part of the SQL surface.
  async tamperLedger() {
    return engine.tamperLedger(this.state);
  }

  spentToday(warrantId) {
    return engine.workspaceSpentToday(this.state, warrantId);
  }
}

/* --------------------------------------------------------------- mapping */

const mapWorkspace = (r) => ({
  id: r.id,
  name: r.name,
  isDemo: r.is_demo,
  ownerId: r.owner_id,
  createdAt: r.created_at,
});

const mapWarrant = (r) => ({
  id: r.id,
  workspaceId: r.workspace_id,
  agentName: r.agent_name,
  purpose: r.purpose,
  allowedTools: Array.isArray(r.allowed_tools) ? r.allowed_tools : [],
  perActionCapCents: r.per_action_cap_cents,
  perDayCapCents: r.per_day_cap_cents,
  expiresAt: r.expires_at,
  status: r.status,
  grantedBy: r.granted_by,
  createdAt: r.created_at,
  revokedAt: r.revoked_at,
});

const mapLedgerEntry = (r) => ({
  id: r.id,
  workspaceId: r.workspace_id,
  warrantId: r.warrant_id,
  agentName: r.agent_name,
  tool: r.tool,
  amountCents: r.amount_cents,
  counterparty: r.counterparty,
  decision: r.decision,
  reasonCode: r.reason_code,
  payload: r.payload,
  receiptNo: r.receipt_no,
  occurredAt: r.occurred_at,
  prevHash: r.prev_hash,
  entryHash: r.entry_hash,
});

/**
 * AmplifyBackend — the deployed Amplify Gen 3 Data API adapter.
 *
 * Keeps a snapshot of the demo workspace's warrants and ledger in memory (so
 * the UI's synchronous render functions work unchanged) and refreshes it after
 * every mutation. Every call sends the publishable key as `apikey` (role anon).
 */
export class AmplifyBackend {
  constructor({ backendUrl, publishableKey }) {
    this.mode = 'amplify';
    this.backendUrl = String(backendUrl || '').replace(/\/+$/, '');
    this.publishableKey = String(publishableKey || '');
    // anon can ask the gate, revoke and read; issuing/editing warrants is an
    // owner action (authenticated only — RLS + grants in the migration).
    this.canManageWarrants = false;
    this.workspace = null;
    this.warrants = [];
    this.ledger = [];
  }

  async request(path, { method = 'GET', body, prefer } = {}) {
    const headers = { apikey: this.publishableKey };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;

    const res = await fetch(`${this.backendUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const err = new Error(data?.message || `Data API ${res.status}`);
      err.status = res.status;
      err.code = data?.code;
      throw err;
    }
    return data;
  }

  async rpc(name, args = {}) {
    const data = await this.request(`/rest/rpc/${name}`, { method: 'POST', body: args });
    return Array.isArray(data) ? data[0] : data;
  }

  async init() {
    const ws = await this.request('/rest/workspaces?select=*&is_demo=eq.true&limit=1');
    if (!Array.isArray(ws) || !ws.length) throw new Error('Demo workspace not found (check apikey / grants)');
    this.workspace = mapWorkspace(ws[0]);
    await this.refresh();
  }

  async refresh() {
    const [warrants, ledger] = await Promise.all([
      this.request('/rest/warrants?select=*&order=created_at.asc'),
      this.request('/rest/ledger_entries?select=*&order=id.asc'),
    ]);
    this.warrants = (warrants || []).map(mapWarrant);
    this.ledger = (ledger || []).map(mapLedgerEntry);
  }

  getWorkspace() {
    return { ...(this.workspace || {}) };
  }

  listWarrants() {
    return this.warrants.map((w) => ({ ...w, allowedTools: [...w.allowedTools] }));
  }

  listLedger() {
    return this.ledger.map((e) => ({ ...e }));
  }

  async evaluateAction({ warrantId, tool, amountCents, counterparty }) {
    const row = await this.rpc('evaluate_action', {
      p_warrant_id: warrantId,
      p_tool: tool,
      p_amount_cents: amountCents ?? 0,
      p_counterparty: counterparty ?? '',
    });
    await this.refresh();
    return {
      decision: row.decision,
      reasonCode: row.reason_code,
      receiptNo: row.receipt_no,
      entryHash: row.entry_hash,
      remainingTodayCents: row.remaining_today_cents,
      occurredAt: row.occurred_at,
    };
  }

  async revokeWarrant(warrantId) {
    const row = await this.rpc('revoke_warrant', { p_warrant_id: warrantId });
    await this.refresh();
    return { revoked: row.revoked, receiptNo: row.receipt_no, revokedAt: row.revoked_at };
  }

  async verifyChain() {
    if (!this.workspace) throw new Error('Backend not initialised');
    await this.refresh(); // pick up edits made directly in the table
    const row = await this.rpc('verify_chain', { p_workspace_id: this.workspace.id });
    return {
      ok: row.ok,
      checked: row.checked,
      firstBadReceipt: row.first_bad_receipt,
      headHash: row.head_hash,
      detail: row.detail,
    };
  }

  async resetDemoWorkspace() {
    const row = await this.rpc('reset_demo_workspace', {});
    await this.refresh();
    return { reset: row.reset, checked: row.checked, headHash: row.head_hash };
  }

  async tamperLedger() {
    const row = await this.rpc('simulate_tamper_demo', {});
    await this.refresh();
    return row?.receipt_no || null;
  }

  async createWarrant() {
    throw new Error('Issuing a warrant needs a signed-in owner. The public sample is read-only for visitors.');
  }

  async updateWarrant() {
    throw new Error('Editing a warrant needs a signed-in owner. The public sample is read-only for visitors.');
  }

  spentToday(warrantId) {
    const now = new Date();
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    let sum = 0;
    for (const e of this.ledger) {
      if (e.warrantId !== warrantId) continue;
      if (e.decision !== 'ALLOW') continue;
      if (e.tool.startsWith('warrant.')) continue;
      if (new Date(e.occurredAt).getTime() >= start) sum += e.amountCents;
    }
    return sum;
  }
}

export function createBackend() {
  const cfg = (typeof window !== 'undefined' && window.WARRANT_CONFIG) || {};
  const backendUrl = String(cfg.backendUrl || '').trim();
  const publishableKey = String(cfg.publishableKey || '').trim();
  if (backendUrl && publishableKey) return new AmplifyBackend({ backendUrl, publishableKey });
  return new LocalBackend();
}
