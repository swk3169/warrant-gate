// api.js — the one seam between the UI and wherever the gate runs.
//
// LocalBackend runs the gate in the browser (gate-engine.js) so the demo needs
// no account, no network and no budget. It mirrors the SQL functions in
// sql/schema.sql one-to-one.
//
// AmplifyBackend (stub) shows how the same six calls map onto AWS Amplify
// Gen 3 Postgres RPCs. It is intentionally NOT active in this offline build:
// it needs a deployed backend and its publishable key (see README → Deploy).

import * as engine from './gate-engine.js';

export class LocalBackend {
  constructor(now = new Date()) {
    this.mode = 'simulator';
    this.state = engine.seedDemoState(now);
  }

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

/**
 * AmplifyBackend — deployment adapter (scaffold, not wired in this offline build).
 *
 * After `aws amplifygen3 deploy` these RPCs exist in the production database
 * (sql/schema.sql). With the Amplify Gen 3 client SDK the wiring is:
 *
 *   import { createClient } from '@aws-amplifygen3/backend-client-js';
 *   const backend = createClient({ url: import.meta.env.VITE_WARRANT_DATA_API_URL,
 *                                  apiKey: import.meta.env.VITE_WARRANT_PUBLISHABLE_KEY });
 *
 *   evaluateAction({ warrantId, tool, amountCents, counterparty })  → backend.rpc('evaluate_action', { p_warrant_id, p_tool, p_amount_cents, p_counterparty })
 *   revokeWarrant(warrantId)                                        → backend.rpc('revoke_warrant', { p_warrant_id })
 *   verifyChain()                                                   → backend.rpc('verify_chain', { p_workspace_id })
 *   resetDemoWorkspace()                                            → backend.rpc('reset_demo_workspace', {})
 *   listWarrants() / listLedger()                                   → backend.from('warrants' / 'ledger_entries').select('*')   // RLS restricts rows
 *   createWarrant / updateWarrant                                   → backend.from('warrants').insert(...) / .update(...)       // owner only (RLS)
 *
 * The anonymous visitor can call the four RPCs and read demo rows; the publishable
 * key cannot INSERT/UPDATE/DELETE ledger_entries (no grant — only the SECURITY
 * DEFINER gate writes).
 */
export class AmplifyBackend {
  constructor(client, workspaceId) {
    this.mode = 'amplify';
    this.client = client;
    this.workspaceId = workspaceId;
  }

  async evaluateAction({ warrantId, tool, amountCents, counterparty }) {
    const { data, error } = await this.client.rpc('evaluate_action', {
      p_warrant_id: warrantId,
      p_tool: tool,
      p_amount_cents: amountCents ?? 0,
      p_counterparty: counterparty ?? '',
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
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
    const { data, error } = await this.client.rpc('revoke_warrant', { p_warrant_id: warrantId });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return { revoked: row.revoked, receiptNo: row.receipt_no, revokedAt: row.revoked_at };
  }

  async verifyChain() {
    const { data, error } = await this.client.rpc('verify_chain', { p_workspace_id: this.workspaceId });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return {
      ok: row.ok,
      checked: row.checked,
      firstBadReceipt: row.first_bad_receipt,
      headHash: row.head_hash,
      detail: row.detail,
    };
  }

  async resetDemoWorkspace() {
    const { data, error } = await this.client.rpc('reset_demo_workspace', {});
    if (error) throw error;
    return Array.isArray(data) ? data[0] : data;
  }
}

export function createBackend() {
  // The offline build always uses the simulator. To switch to Amplify, return
  // an AmplifyBackend instance once the backend is deployed.
  return new LocalBackend();
}
