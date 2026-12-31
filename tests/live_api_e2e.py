#!/usr/bin/env python3
"""Live Data API E2E against a deployed Amplify Gen 3 backend, as `anon`.

Reads AMPLIFY_BACKEND_URL and AMPLIFY_BACKEND_PUBLISHABLE_KEY from the
environment (both public values — see `aws amplifygen3 backend info -e preview`).
Never prints the key.

    AMPLIFY_BACKEND_URL=... AMPLIFY_BACKEND_PUBLISHABLE_KEY=... \
        python3 tests/live_api_e2e.py

Loop: 4 gate scenarios -> revoke -> verify -> tamper -> verify (broken)
      -> reset -> verify (intact) -> anon INSERT denied.
"""
import json
import os
import sys
import urllib.error
import urllib.request

BASE = os.environ["AMPLIFY_BACKEND_URL"].rstrip("/")
KEY = os.environ["AMPLIFY_BACKEND_PUBLISHABLE_KEY"]

DEMO_WS = "11111111-1111-4111-8111-111111111111"
SUPPORT = "aaaa0000-0000-4000-8000-000000000001"
BILLING = "bbbb0000-0000-4000-8000-000000000002"
TRIAGE = "cccc0000-0000-4000-8000-000000000003"

failures = 0


def call(method, path, body=None):
    req = urllib.request.Request(
        BASE + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"apikey": KEY, **({"content-type": "application/json"} if body is not None else {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            payload = json.loads(raw)
        except Exception:
            payload = raw.decode(errors="replace")
        return e.code, payload


def rpc(name, args=None):
    status, data = call("POST", f"/rest/rpc/{name}", args or {})
    if status != 200:
        raise RuntimeError(f"rpc {name} -> {status} {data}")
    return data[0] if isinstance(data, list) else data


def check(name, cond, detail=""):
    global failures
    print(f"{'PASS' if cond else 'FAIL'}  {name}{('  ' + detail) if detail else ''}")
    if not cond:
        failures += 1


print(f"Amplify Gen 3 live Data API E2E — {BASE}\n")

status, data = call("GET", "/rest/workspaces?select=id,name,is_demo&is_demo=eq.true")
check("GET /rest/workspaces (anon, RLS demo row)", status == 200 and len(data) == 1 and data[0]["is_demo"], f"{status} {data}")

row = rpc("evaluate_action", {"p_warrant_id": SUPPORT, "p_tool": "issue_refund", "p_amount_cents": 4000, "p_counterparty": "customer #2001"})
check("ALLOW · OK", row["decision"] == "ALLOW" and row["reason_code"] == "OK", f"{row['receipt_no']} hash {row['entry_hash'][:12]}… remaining {row['remaining_today_cents']}")

row = rpc("evaluate_action", {"p_warrant_id": SUPPORT, "p_tool": "issue_refund", "p_amount_cents": 25000, "p_counterparty": "customer #2002"})
check("DENY · OVER_PER_ACTION_CAP", row["decision"] == "DENY" and row["reason_code"] == "OVER_PER_ACTION_CAP", f"{row['receipt_no']}")
cap_receipt = row["receipt_no"]

row = rpc("evaluate_action", {"p_warrant_id": TRIAGE, "p_tool": "send_email", "p_amount_cents": 0, "p_counterparty": "shared inbox"})
check("DENY · WARRANT_REVOKED", row["decision"] == "DENY" and row["reason_code"] == "WARRANT_REVOKED", f"{row['receipt_no']}")

row = rpc("evaluate_action", {"p_warrant_id": SUPPORT, "p_tool": "export_customers", "p_amount_cents": 0, "p_counterparty": "all customers"})
check("DENY · TOOL_NOT_GRANTED", row["decision"] == "DENY" and row["reason_code"] == "TOOL_NOT_GRANTED", f"{row['receipt_no']}")

rev = rpc("revoke_warrant", {"p_warrant_id": BILLING})
check("revoke_warrant (Billing Bot)", rev["revoked"] is True, f"control receipt {rev['receipt_no']}")

row = rpc("evaluate_action", {"p_warrant_id": BILLING, "p_tool": "pay_invoice", "p_amount_cents": 100, "p_counterparty": "vendor #7"})
check("next call after revoke → DENY · WARRANT_REVOKED", row["decision"] == "DENY" and row["reason_code"] == "WARRANT_REVOKED", f"{row['receipt_no']}")

v = rpc("verify_chain", {"p_workspace_id": DEMO_WS})
check("verify_chain → intact", v["ok"] is True and v["checked"] == 9 and v["first_bad_receipt"] is None, f"checked {v['checked']}, head {str(v['head_hash'])[:12]}…")

t = rpc("simulate_tamper_demo", {})
check("simulate_tamper_demo edits R-000001", t["receipt_no"] == "R-000001" and t["new_amount_cents"] == t["old_amount_cents"] + 100, f"{t['old_amount_cents']} → {t['new_amount_cents']} cents")

v = rpc("verify_chain", {"p_workspace_id": DEMO_WS})
check("verify_chain → TAMPER DETECTED", v["ok"] is False and v["first_bad_receipt"] == "R-000001" and "ENTRY_HASH_MISMATCH" in v["detail"], f"first_bad_receipt {v['first_bad_receipt']} · {v['detail']}")

r = rpc("reset_demo_workspace", {})
check("reset_demo_workspace", r["reset"] is True and r["checked"] == 3, f"checked {r['checked']}")

v = rpc("verify_chain", {"p_workspace_id": DEMO_WS})
check("verify_chain → intact after reset", v["ok"] is True and v["checked"] == 3, f"checked {v['checked']}")

status, data = call("POST", "/rest/ledger_entries", {
    "workspace_id": DEMO_WS, "agent_name": "attacker", "tool": "issue_refund", "amount_cents": 1,
    "decision": "ALLOW", "reason_code": "OK", "receipt_no": "R-999999",
    "occurred_at": "2026-12-31T00:00:00Z", "prev_hash": "GENESIS", "entry_hash": "forged",
})
code = data.get("code") if isinstance(data, dict) else None
check("anon direct INSERT into ledger_entries is denied", status in (401, 403) and code == "42501", f"HTTP {status} {code}")

status, data = call("POST", "/rest/rpc/reset_demo_workspace", {})
print(f"\n{'ALL LIVE API CHECKS PASSED' if failures == 0 else str(failures) + ' CHECK(S) FAILED'}")
sys.exit(1 if failures else 0)
