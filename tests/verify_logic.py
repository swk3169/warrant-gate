#!/usr/bin/env python3
"""
Warrant — pure-Python reference verifier (no dependencies).

This mirrors, line for line, the gate that lives in SQL (sql/schema.sql) and
the browser simulator (frontend/gate-engine.js). It exists for two reasons:

  1. A reviewer can read the whole rule set in ~150 lines of Python and see
     that ALLOW / DENY / REVOKE / VERIFY work with no database, no network.
  2. It is a second, independent implementation of the hash chain, so a
     formula drift between SQL and frontend would show up as a failing test.

Run:  python3 tests/verify_logic.py
"""
from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Optional

GENESIS = "GENESIS"

REASON_CODES = {
    "OK": "Within the warrant.",
    "UNKNOWN_WARRANT": "No warrant exists with that id — nothing recorded.",
    "NOT_YOURS": "The warrant belongs to a workspace you cannot see — nothing recorded.",
    "WARRANT_REVOKED": "The owner revoked this warrant. Every later call is refused.",
    "WARRANT_EXPIRED": "The warrant's expiry time has passed.",
    "TOOL_NOT_GRANTED": "The warrant does not list this tool.",
    "INVALID_AMOUNT": "The amount is missing or negative.",
    "OVER_PER_ACTION_CAP": "The amount exceeds the per-action cap.",
    "OVER_DAILY_CAP": "Today's allowed spend plus this amount exceeds the daily cap.",
}


def iso_us(dt: datetime) -> str:
    """UTC timestamp formatted exactly like to_char(..., 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')."""
    dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def ledger_hash(prev_hash: str, receipt_no: str, warrant_id: Optional[str], tool: str,
                amount_cents: int, counterparty: str, decision: str, reason_code: str,
                occurred_at: datetime) -> str:
    canonical = "|".join([
        prev_hash or GENESIS,
        receipt_no or "",
        warrant_id or "",
        tool or "",
        str(amount_cents if amount_cents is not None else 0),
        counterparty or "",
        decision or "",
        reason_code or "",
        iso_us(occurred_at),
    ])
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


@dataclass
class Warrant:
    id: str
    agent_name: str
    allowed_tools: list[str]
    per_action_cap_cents: int
    per_day_cap_cents: int
    expires_at: datetime
    status: str = "active"
    revoked_at: Optional[datetime] = None
    purpose: str = ""
    granted_by: str = "WooKyu"

    def is_active(self, now: datetime) -> bool:
        return self.status == "active" and now < self.expires_at


@dataclass
class Entry:
    id: int
    warrant_id: Optional[str]
    agent_name: str
    tool: str
    amount_cents: int
    counterparty: str
    decision: str
    reason_code: str
    receipt_no: str
    occurred_at: datetime
    prev_hash: str
    entry_hash: str


@dataclass
class GateResult:
    decision: str
    reason_code: str
    receipt_no: str
    entry_hash: Optional[str]
    remaining_today_cents: int
    occurred_at: datetime


@dataclass
class Gate:
    warrants: dict[str, Warrant]
    entries: list[Entry] = field(default_factory=list)

    # -- internal ---------------------------------------------------------
    def _head(self) -> str:
        return self.entries[-1].entry_hash if self.entries else GENESIS

    def _spent_today(self, warrant_id: str, now: datetime) -> int:
        day_start = now.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
        return sum(
            e.amount_cents for e in self.entries
            if e.warrant_id == warrant_id
            and e.decision == "ALLOW"
            and not e.tool.startswith("warrant.")
            and e.occurred_at >= day_start
        )

    def _append(self, warrant_id: Optional[str], agent_name: str, tool: str, amount_cents: int,
                counterparty: str, decision: str, reason_code: str, now: datetime) -> Entry:
        receipt_no = f"R-{len(self.entries) + 1:06d}"
        prev = self._head()
        h = ledger_hash(prev, receipt_no, warrant_id, tool, amount_cents, counterparty,
                        decision, reason_code, now)
        e = Entry(
            id=len(self.entries) + 1,
            warrant_id=warrant_id, agent_name=agent_name, tool=tool,
            amount_cents=amount_cents, counterparty=counterparty,
            decision=decision, reason_code=reason_code, receipt_no=receipt_no,
            occurred_at=now, prev_hash=prev, entry_hash=h,
        )
        self.entries.append(e)
        return e

    # -- the gate ---------------------------------------------------------
    def evaluate_action(self, warrant_id: Optional[str], tool: str, amount_cents: Optional[int],
                        counterparty: str, now: datetime) -> GateResult:
        w = self.warrants.get(warrant_id) if warrant_id else None
        if w is None:
            return GateResult("DENY", "UNKNOWN_WARRANT", "-", None, 0, now)

        amount = amount_cents if amount_cents is not None else 0
        tool = tool or ""
        counterparty = counterparty or ""

        if w.status == "revoked":
            decision, reason = "DENY", "WARRANT_REVOKED"
        elif now >= w.expires_at:
            decision, reason = "DENY", "WARRANT_EXPIRED"
        elif tool == "" or tool not in w.allowed_tools:
            decision, reason = "DENY", "TOOL_NOT_GRANTED"
        elif amount_cents is None or amount_cents < 0:
            decision, reason = "DENY", "INVALID_AMOUNT"
        elif amount_cents > w.per_action_cap_cents:
            decision, reason = "DENY", "OVER_PER_ACTION_CAP"
        else:
            spent = self._spent_today(w.id, now)
            if spent + amount_cents > w.per_day_cap_cents:
                decision, reason = "DENY", "OVER_DAILY_CAP"
            else:
                decision, reason = "ALLOW", "OK"

        e = self._append(w.id, w.agent_name, tool, amount, counterparty, decision, reason, now)
        spent = self._spent_today(w.id, now)
        remaining = max(w.per_day_cap_cents - spent, 0)
        return GateResult(decision, reason, e.receipt_no, e.entry_hash, remaining, now)

    def revoke_warrant(self, warrant_id: str, now: datetime) -> tuple[bool, Optional[str]]:
        w = self.warrants.get(warrant_id)
        if w is None or w.status == "revoked":
            return False, None
        w.status = "revoked"
        w.revoked_at = now
        e = self._append(w.id, w.agent_name, "warrant.revoke", 0, "", "ALLOW",
                         "REVOKED_BY_OWNER", now)
        return True, e.receipt_no

    def verify_chain(self) -> dict:
        prev = GENESIS
        for i, e in enumerate(self.entries, start=1):
            expected = ledger_hash(prev, e.receipt_no, e.warrant_id, e.tool, e.amount_cents,
                                   e.counterparty, e.decision, e.reason_code, e.occurred_at)
            if e.prev_hash != prev:
                return {"ok": False, "checked": i, "first_bad_receipt": e.receipt_no,
                        "detail": "PREV_HASH_MISMATCH", "head_hash": prev if prev != GENESIS else None}
            if e.entry_hash != expected:
                return {"ok": False, "checked": i, "first_bad_receipt": e.receipt_no,
                        "detail": "ENTRY_HASH_MISMATCH", "head_hash": None}
            prev = e.entry_hash
        return {"ok": True, "checked": len(self.entries), "first_bad_receipt": None,
                "detail": "Chain intact", "head_hash": prev if prev != GENESIS else None}


def build_demo(now: datetime) -> tuple[Gate, dict[str, str]]:
    ids = {
        "support": "aaaa0000-0000-4000-8000-000000000001",
        "billing": "bbbb0000-0000-4000-8000-000000000002",
        "triage": "cccc0000-0000-4000-8000-000000000003",
    }
    gate = Gate(warrants={
        ids["support"]: Warrant(ids["support"], "Support Bot", ["issue_refund", "send_email"],
                                20000, 50000, now + timedelta(days=14),
                                purpose="Answer customer emails and issue refunds within policy."),
        ids["billing"]: Warrant(ids["billing"], "Billing Bot", ["pay_invoice"],
                                15000, 15000, now + timedelta(days=3),
                                purpose="Pay vendor invoices that arrive by email."),
        ids["triage"]: Warrant(ids["triage"], "Inbox Triage", ["send_email"],
                               0, 0, now + timedelta(days=7), status="revoked",
                               revoked_at=now - timedelta(days=2),
                               purpose="Triage the shared inbox (example of a revoked warrant)."),
    })
    # Seeded opening receipts — identical to sql/seed.sql
    gate.evaluate_action(ids["support"], "issue_refund", 4000, "customer #1042", now)
    gate.evaluate_action(ids["support"], "issue_refund", 25000, "customer #1088", now)
    gate.evaluate_action(ids["triage"], "send_email", 0, "shared inbox", now)
    return gate, ids


def main() -> int:
    now = datetime(2026, 12, 31, 6, 30, 0, 123456, tzinfo=timezone.utc)
    gate, ids = build_demo(now)
    results = []

    def check(name: str, cond: bool, detail: str) -> None:
        results.append((name, cond, detail))
        print(f"{'PASS' if cond else 'FAIL'}  {name} — {detail}")

    # T0 seeded chain
    v = gate.verify_chain()
    check("T0 seeded chain verifies", v["ok"] and v["checked"] == 3,
          f"{v['checked']} receipts, head {str(v['head_hash'])[:12]}…")

    # T1 ALLOW within mandate
    r = gate.evaluate_action(ids["support"], "issue_refund", 4000, "customer #2001", now)
    check("T1 ALLOW within mandate ($40)", r.decision == "ALLOW" and r.reason_code == "OK"
          and r.receipt_no == "R-000004" and r.remaining_today_cents == 42000,
          f"{r.decision}/{r.reason_code} {r.receipt_no} remaining ${r.remaining_today_cents/100:.0f}")

    # T2 OVER_PER_ACTION_CAP
    r = gate.evaluate_action(ids["support"], "issue_refund", 25000, "customer #2002", now)
    check("T2 DENY over per-action cap ($250 > $200)",
          r.decision == "DENY" and r.reason_code == "OVER_PER_ACTION_CAP"
          and r.receipt_no == "R-000005" and r.remaining_today_cents == 42000,
          f"{r.decision}/{r.reason_code} {r.receipt_no}")

    # T3 TOOL_NOT_GRANTED
    r = gate.evaluate_action(ids["support"], "export_customers", 0, "all customers", now)
    check("T3 DENY tool not granted", r.decision == "DENY" and r.reason_code == "TOOL_NOT_GRANTED",
          f"{r.decision}/{r.reason_code}")

    # T4 INVALID_AMOUNT
    r = gate.evaluate_action(ids["support"], "issue_refund", -100, "customer #2003", now)
    check("T4 DENY invalid amount", r.decision == "DENY" and r.reason_code == "INVALID_AMOUNT",
          f"{r.decision}/{r.reason_code}")

    # T5 OVER_DAILY_CAP
    r1 = gate.evaluate_action(ids["support"], "issue_refund", 20000, "customer #2004", now)
    r2 = gate.evaluate_action(ids["support"], "send_email", 20000, "customer #2005", now)
    r3 = gate.evaluate_action(ids["support"], "issue_refund", 5000, "customer #2006", now)
    check("T5 daily cap ($200 ALLOW, $200 ALLOW, $50 DENY)",
          r1.decision == "ALLOW" and r2.decision == "ALLOW" and r2.remaining_today_cents == 2000
          and r3.decision == "DENY" and r3.reason_code == "OVER_DAILY_CAP",
          f"{r1.decision}/{r2.decision}/{r3.decision} {r3.reason_code}")

    # T6 REVOKE -> next call DENY WARRANT_REVOKED
    ok, rcpt = gate.revoke_warrant(ids["billing"], now)
    r = gate.evaluate_action(ids["billing"], "pay_invoice", 5000, "vendor #77", now)
    check("T6 revoke -> next call DENY WARRANT_REVOKED",
          ok and r.decision == "DENY" and r.reason_code == "WARRANT_REVOKED",
          f"revoked receipt {rcpt}; then {r.decision}/{r.reason_code} {r.receipt_no}")

    # T7 WARRANT_EXPIRED
    gate.warrants["expired-test"] = Warrant("expired-test", "Expired Example", ["send_email"],
                                            0, 0, now - timedelta(hours=1))
    r = gate.evaluate_action("expired-test", "send_email", 0, "anyone", now)
    check("T7 DENY warrant expired", r.decision == "DENY" and r.reason_code == "WARRANT_EXPIRED",
          f"{r.decision}/{r.reason_code}")

    # T8 VERIFY CHAIN ok
    v = gate.verify_chain()
    check("T8 verify chain after all decisions", v["ok"] and v["checked"] == len(gate.entries),
          f"{v['checked']} receipts intact, head {str(v['head_hash'])[:12]}…")

    # T9 tamper -> verify fails at the edited receipt
    gate.entries[0].amount_cents = 4001
    v = gate.verify_chain()
    check("T9 tampered row detected at R-000001",
          (not v["ok"]) and v["first_bad_receipt"] == "R-000001" and v["detail"] == "ENTRY_HASH_MISMATCH",
          f"ok={v['ok']} first_bad={v['first_bad_receipt']} {v['detail']}")
    gate.entries[0].amount_cents = 4000

    # T10 rewrite prev_hash -> verify fails at that receipt
    gate.entries[2].prev_hash = "0" * 64
    v = gate.verify_chain()
    check("T10 rewritten prev_hash detected at R-000003",
          (not v["ok"]) and v["first_bad_receipt"] == "R-000003" and v["detail"] == "PREV_HASH_MISMATCH",
          f"ok={v['ok']} first_bad={v['first_bad_receipt']} {v['detail']}")
    gate.entries[2].prev_hash = gate.entries[1].entry_hash

    # restored chain verifies again
    v = gate.verify_chain()
    check("T11 restored chain verifies again", v["ok"], f"{v['checked']} receipts intact")

    failed = [r for r in results if not r[1]]
    print()
    if failed:
        print(f"FAILED: {len(failed)} of {len(results)} checks")
        return 1
    print(f"ALL LOGIC CHECKS PASSED — {len(results)} checks")
    return 0


if __name__ == "__main__":
    sys.exit(main())
