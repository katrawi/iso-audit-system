"""اختبارات التحقق الشامل (Security, Audit Trail, CAPA, Reports, DB Integrity)
لنظام التدقيق الداخلي الإلكتروني ISO 21001:2025 — جامعة الزرقاء."""
import base64
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from seed import UNIFIED_PASSWORD

BASE = "http://127.0.0.1:8100"


def req(path: str, method: str = "GET", data=None, token: str = "", headers: dict | None = None):
    h = dict(headers or {})
    if token:
        h["Authorization"] = f"Bearer {token}"
    body = None
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        h["Content-Type"] = "application/json"
    r = urllib.request.Request(BASE + path, data=body, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=20) as resp:
            raw = resp.read()
            ct = resp.headers.get("Content-Type", "")
            if "application/json" in ct:
                return resp.status, json.loads(raw.decode("utf-8")), dict(resp.headers)
            return resp.status, raw, dict(resp.headers)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="ignore")
        try:
            return e.code, json.loads(raw), dict(e.headers)
        except Exception:
            return e.code, raw, dict(e.headers)


def test_python_optimize_token_forgery():
    """P0-A1: التأكد من رفض التوكن المزور حتى عند تشغيل Python بوضع -O."""
    payload = base64.urlsafe_b64encode(
        json.dumps({"u": 1, "r": "admin", "n": "Forged", "exp": 9999999999}).encode()
    ).decode()
    forged = f"{payload}.deadbeef"
    code = (
        "import main, database; db = database.SessionLocal(); "
        "from fastapi import HTTPException\n"
        "try:\n"
        f"    main._current({forged!r}, db)\n"
        "    raise SystemExit('FAIL: forged token accepted')\n"
        "except HTTPException as e:\n"
        "    assert e.status_code == 401, e.status_code\n"
        "    print('OK_OPTIMIZE_REJECTED')\n"
    )
    out = subprocess.check_output(
        [sys.executable, "-O", "-c", code],
        cwd=os.path.dirname(os.path.abspath(__file__)),
        text=True,
    )
    assert "OK_OPTIMIZE_REJECTED" in out


def test_openapi_disabled_in_prod():
    """S1/O4: التأكد من إغلاق /openapi.json و /docs افتراضياً."""
    code, _, _ = req("/openapi.json")
    assert code == 404, f"Expected 404 for /openapi.json, got {code}"


def test_auth_and_session_revocation():
    """P0-A1 / P1-S1: تسجيل الدخول، حامل التوكن في الهيدر، وإبطال الجلسة عند الخروج."""
    code, data, _ = req("/api/login", "POST", {"username": "iso", "password": "wrong"})
    assert code == 401

    # Forged token over HTTP
    code, _, _ = req("/api/me", token="1.forgedsecret")
    assert code == 401

    code, login, _ = req("/api/login", "POST", {"username": "iso", "password": UNIFIED_PASSWORD})
    assert code == 200 and login["role"] == "admin"
    token = login["token"]

    code, me, _ = req("/api/me", token=token)
    assert code == 200 and me["role"] == "admin"

    # Ticket generation
    code, tkt, _ = req("/api/ticket", "POST", token=token)
    assert code == 200 and tkt["ticket"].startswith("tkt.")

    # Logout revokes session AND tickets tied to that session
    code, _, _ = req("/api/logout", "POST", token=token)
    assert code == 200

    code, _, _ = req("/api/me", token=token)
    assert code == 401, "Revoked session should fail"

    code, _, _ = req(f"/api/me?token={tkt['ticket']}")
    assert code == 401, "Ticket of revoked session should fail"


def test_role_guard_and_unit_capa_flow():
    """P1-S6 / P1-S7: صلاحيات الوحدة، منع الوصول إلى /api/admin/standards، وبوابة CAPA للوحدة."""
    _, admin_login, _ = req("/api/login", "POST", {"username": "iso", "password": UNIFIED_PASSWORD})
    admin_tok = admin_login["token"]

    _, unit_login, _ = req("/api/login", "POST", {"username": "it", "password": UNIFIED_PASSWORD})
    unit_tok = unit_login["token"]

    # Unit must be forbidden from admin standards
    code, _, _ = req("/api/admin/standards", token=unit_tok)
    assert code == 403, f"Expected 403 for unit on /api/admin/standards, got {code}"

    # Admin creates CAPA for IT college
    code, created, _ = req(
        "/api/admin/capas",
        "POST",
        {
            "source": "تدقيق داخلي",
            "unit_name": "كلية تكنولوجيا المعلومات",
            "clause": "8.5",
            "nc_type": "NC بسيطة",
            "problem": "اختبار تدفق CAPA بين المدقق والوحدة",
            "status": "مفتوح",
        },
        token=admin_tok,
    )
    assert code == 200, f"Create CAPA failed: {code} {created}"
    capa_id = created["capa"]["id"]

    # Admin cannot close CAPA with empty fields (P1-S6)
    code, err, _ = req(
        f"/api/admin/capas/{capa_id}",
        "PUT",
        {
            "unit_name": "كلية تكنولوجيا المعلومات",
            "problem": "اختبار تدفق CAPA بين المدقق والوحدة",
            "status": "مغلق",
        },
        token=admin_tok,
    )
    assert code == 400, f"Closing empty CAPA must return 400, got {code}"

    # Unit sees its CAPA and updates root cause + action + evidence
    code, my_capas, _ = req("/api/my/capas", token=unit_tok)
    assert code == 200 and any(c["id"] == capa_id for c in my_capas)

    # Unit cannot set status directly to مغلق
    code, _, _ = req(
        f"/api/my/capas/{capa_id}",
        "PUT",
        {"status": "مغلق"},
        token=unit_tok,
    )
    assert code == 403, f"Expected 403 when unit tries to close CAPA, got {code}"

    # Unit submits response and requests effectiveness verification
    code, _, _ = req(
        f"/api/my/capas/{capa_id}",
        "PUT",
        {
            "containment": "احتواء فوري",
            "root_cause": "عدم تحديث نموذج المراجعة الفصلية",
            "corrective_action": "اعتماد نموذج محدث وتعميمه على الأقسام",
            "evidence": "محضر مجلس الكلية رقم 12/2026",
            "status": "تحقق الفاعلية",
        },
        token=unit_tok,
    )
    assert code == 200

    # Admin verifies effectiveness and closes CAPA
    code, _, _ = req(
        f"/api/admin/capas/{capa_id}",
        "PUT",
        {
            "unit_name": "كلية تكنولوجيا المعلومات",
            "clause": "8.5",
            "nc_type": "NC بسيطة",
            "problem": "اختبار تدفق CAPA بين المدقق والوحدة",
            "containment": "احتواء فوري",
            "root_cause": "عدم تحديث نموذج المراجعة الفصلية",
            "corrective_action": "اعتماد نموذج محدث وتعميمه على الأقسام",
            "evidence": "محضر مجلس الكلية رقم 12/2026",
            "effectiveness": "تم التحقق من التطبيق الفعلي في عينة من 3 أقسام",
            "status": "مغلق",
        },
        token=admin_tok,
    )
    assert code == 200

    # Clean up test CAPA
    code, _, _ = req(f"/api/admin/capas/{capa_id}", "DELETE", token=admin_tok)
    assert code == 200


def test_reports_and_audit_log():
    """F7/F8/A4/S9: فحص تقارير HTML و PDF وسجل التدقيق والنسخ الاحتياطي."""
    _, admin_login, _ = req("/api/login", "POST", {"username": "iso", "password": UNIFIED_PASSWORD})
    admin_tok = admin_login["token"]

    # Unit HTML report via short-lived ticket
    _, tkt, _ = req("/api/ticket", "POST", token=admin_tok)
    code, html_bytes, headers = req(f"/api/admin/report/2?token={tkt['ticket']}")
    assert code == 200, f"Report failed: {code} {html_bytes}"
    html_text = html_bytes.decode("utf-8")
    assert "onclick=" not in html_text, "CSP violation: inline onclick found in report HTML"
    assert "/report-actions.js" in html_text
    assert '<h2 class="sec"><span class="num">9</span>المصادقة والتوقيعات</h2>' in html_text

    # Institution HTML report
    code, inst_bytes, _ = req(f"/api/admin/report-institution?token={tkt['ticket']}")
    assert code == 200
    inst_text = inst_bytes.decode("utf-8")
    assert '<h2 class="sec"><span class="num">7</span>المصادقة والتوقيعات</h2>' in inst_text

    # Audit log & backups
    code, logs, _ = req("/api/admin/audit-log?limit=20", token=admin_tok)
    assert code == 200 and len(logs) > 0

    code, bkp, _ = req("/api/admin/backup", "POST", token=admin_tok)
    assert code == 200 and bkp["ok"] is True


def test_pdf_cache_and_closed_audit_lock():
    """S11 / F10: التحقق من إصدار PDF مع إصابة الذاكرة المخبأة (Cache Hit)، ومنع التعديل على تدقيق مغلق."""
    _, admin_login, _ = req("/api/login", "POST", {"username": "iso", "password": UNIFIED_PASSWORD})
    admin_tok = admin_login["token"]

    _, tkt1, _ = req("/api/ticket", "POST", token=admin_tok)
    code1, pdf1, h1 = req(f"/api/admin/report/2/pdf?token={tkt1['ticket']}")
    assert code1 == 200 and pdf1[:4] == b"%PDF", f"PDF export failed: {code1}"

    _, tkt2, _ = req("/api/ticket", "POST", token=admin_tok)
    code2, pdf2, h2 = req(f"/api/admin/report/2/pdf?token={tkt2['ticket']}")
    assert code2 == 200 and pdf1 == pdf2, "Cached PDF bytes must match despite new ticket"

    # Create a closed audit and verify adding findings or deleting it is blocked
    code, created, _ = req(
        "/api/admin/audits",
        "POST",
        {
            "audit_type": "داخلي",
            "scope": "كلية تكنولوجيا المعلومات",
            "auditee": "كلية تكنولوجيا المعلومات",
            "status": "مغلق",
        },
        token=admin_tok,
    )
    assert code == 200
    aid = created["audit"]["id"]

    # Adding finding to closed audit must return 400
    code, _, _ = req(
        f"/api/admin/audits/{aid}/findings",
        "POST",
        {"clause": "7.5", "finding_type": "OFI", "description": "اختبار قفل التدقيق"},
        token=admin_tok,
    )
    assert code == 400, f"Adding finding to closed audit must return 400, got {code}"

    # Deleting closed audit must return 400
    code, _, _ = req(f"/api/admin/audits/{aid}", "DELETE", token=admin_tok)
    assert code == 400, f"Deleting closed audit must return 400, got {code}"

    # Reopen and delete
    code, _, _ = req(
        f"/api/admin/audits/{aid}",
        "PUT",
        {
            "audit_type": "داخلي",
            "scope": "كلية تكنولوجيا المعلومات",
            "auditee": "كلية تكنولوجيا المعلومات",
            "status": "مخطط",
        },
        token=admin_tok,
    )
    assert code == 200
    code, _, _ = req(f"/api/admin/audits/{aid}", "DELETE", token=admin_tok)
    assert code == 200


def test_audit_cycles_separation():
    """التحقق من نظام دورات التدقيق السنوية (دورتين في العام الأكاديمي) وفصل الأدلة بين الدورات."""
    _, admin_login, _ = req("/api/login", "POST", {"username": "iso", "password": UNIFIED_PASSWORD})
    admin_tok = admin_login["token"]
    _, unit_login, _ = req("/api/login", "POST", {"username": "it", "password": UNIFIED_PASSWORD})
    unit_tok = unit_login["token"]

    code, c_resp, _ = req("/api/cycles", token=unit_tok)
    assert code == 200 and len(c_resp["cycles"]) >= 2, f"Expected >=2 cycles, got {c_resp}"
    cur_id = c_resp["current_cycle_id"]
    assert cur_id is not None

    c1 = next((c for c in c_resp["cycles"] if c["code"] == "2025-2026-C1"), c_resp["cycles"][0])
    c2 = next((c for c in c_resp["cycles"] if c["code"] == "2025-2026-C2"), c_resp["cycles"][1])

    # Check unit standards for C1 vs C2
    code, std_c1, _ = req(f"/api/my/standards?cycle_id={c1['id']}", token=unit_tok)
    assert code == 200 and std_c1["cycle"]["id"] == c1["id"]

    code, std_c2, _ = req(f"/api/my/standards?cycle_id={c2['id']}", token=unit_tok)
    assert code == 200 and std_c2["cycle"]["id"] == c2["id"]
    c2_subs = sum(len(s.get("submissions") or []) for s in std_c2["standards"])
    assert c2_subs == 0, f"Expected 0 submissions in planned C2 cycle, got {c2_subs}"


if __name__ == "__main__":
    tests = [
        test_python_optimize_token_forgery,
        test_openapi_disabled_in_prod,
        test_auth_and_session_revocation,
        test_role_guard_and_unit_capa_flow,
        test_reports_and_audit_log,
        test_pdf_cache_and_closed_audit_lock,
        test_audit_cycles_separation,
    ]
    for t in tests:
        t()
        print(f"PASS: {t.__name__}")
    print("ALL_TESTS_PASSED")
