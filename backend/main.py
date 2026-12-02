"""الخادم — واجهة API (FastAPI) + تقديم الواجهة الأمامية المبنية (React)."""
import base64
import hashlib
import hmac
import json
import logging
import logging.handlers
import os
import re
import secrets
import shutil
import time
import traceback
import uuid
from collections import defaultdict, deque
from contextvars import ContextVar
from datetime import datetime, timedelta
from typing import Optional, List, Literal

from fastapi import FastAPI, Depends, HTTPException, UploadFile, File, Form, Request
from fastapi.responses import (HTMLResponse, FileResponse, RedirectResponse,
                               JSONResponse)
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, field_validator
from sqlalchemy import func, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from urllib.parse import quote

from database import (get_db, SECRET, BASE_DIR, DATA_DIR, DB_PATH, engine,
                      SessionLocal, backup_db)
from models import (Unit, Standard, Submission, Feedback, Learning,
                    unit_standards, ControlledDocument, DocumentVersion,
                    AuditProgram, AuditFinding, Capa, UserSession, AuditLog,
                    AuditCycle)
from audit_engine import analyze, progress_of
from report_builder import render_unit_report, render_institution_report
from pdf_export import build_pdf, cleanup_cache

UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")
STATIC_DIR = os.path.join(BASE_DIR, "static")
os.makedirs(UPLOAD_DIR, exist_ok=True)

# ---------------- السجلات ----------------
LOG_DIR = os.path.join(DATA_DIR, "logs")
os.makedirs(LOG_DIR, exist_ok=True)
logger = logging.getLogger("zu.iso")
if not logger.handlers:
    logger.setLevel(logging.INFO)
    _fh = logging.handlers.RotatingFileHandler(
        os.path.join(LOG_DIR, "app.log"), maxBytes=3_000_000,
        backupCount=6, encoding="utf-8")
    _fh.setFormatter(logging.Formatter(
        "%(asctime)s | %(levelname)s | %(message)s"))
    logger.addHandler(_fh)

_request_ip: ContextVar[str] = ContextVar("request_ip", default="")


class _RedactFilter(logging.Filter):
    """إخفاء الرموز والتذاكر من سجلات الوصول."""

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: D102
        try:
            if isinstance(record.args, tuple):
                record.args = tuple(
                    re.sub(r"(token|ticket)=[^&\s]+", r"\1=***", a)
                    if isinstance(a, str) else a
                    for a in record.args
                )
            if isinstance(record.msg, str) and ("token=" in record.msg or "ticket=" in record.msg):
                record.msg = re.sub(r"(token|ticket)=[^&\s]+", r"\1=***", record.msg)
        except Exception:
            pass
        return True


logging.getLogger("uvicorn.access").addFilter(_RedactFilter())
logging.getLogger("uvicorn.error").addFilter(_RedactFilter())


def _table_cols(conn, table: str) -> list[str]:
    try:
        return [r[1] for r in conn.execute(text(f"PRAGMA table_info({table})"))]
    except Exception:
        return []


def _add_col(conn, table: str, column: str, ddl: str) -> None:
    if column not in _table_cols(conn, table):
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))


def _migrate():
    """ترحيل قاعدة بيانات موجودة — يحتفظ بكل الرفوعات والملاحظات.

    تُؤخذ نسخة احتياطية قبل أي تغيير على المخطط.
    """
    if os.path.exists(DB_PATH):
        try:
            backup_db("pre-migrate")
        except Exception:
            logger.exception("تعذّر أخذ نسخة احتياطية قبل الترحيل")

    with engine.connect() as c:
        # --- الأعمدة القديمة ---
        _add_col(c, "feedbacks", "correction", "VARCHAR")
        _add_col(c, "submissions", "final_status", "VARCHAR")
        _add_col(c, "units", "section", "VARCHAR DEFAULT ''")
        _add_col(c, "learnings", "admin_guidance", "JSON DEFAULT '[]'")

        # --- الأمن والحاكمية ---
        _add_col(c, "units", "is_active", "INTEGER DEFAULT 1")
        _add_col(c, "units", "must_change_password", "INTEGER DEFAULT 0")
        _add_col(c, "units", "last_login_at", "DATETIME")

        # --- سلامة سجل التدقيق (حذف منطقي + أثر المحرك) ---
        _add_col(c, "submissions", "file_sha256", "VARCHAR")
        _add_col(c, "submissions", "engine", "VARCHAR DEFAULT ''")
        _add_col(c, "submissions", "engine_model", "VARCHAR DEFAULT ''")
        _add_col(c, "submissions", "engine_score", "FLOAT")
        _add_col(c, "submissions", "engine_reasons", "JSON")
        _add_col(c, "submissions", "prompt_hash", "VARCHAR DEFAULT ''")
        _add_col(c, "submissions", "deleted_at", "DATETIME")
        _add_col(c, "submissions", "deleted_by", "INTEGER")
        _add_col(c, "submissions", "delete_reason", "VARCHAR DEFAULT ''")

        # --- ربط بالمعرّف لا بالاسم ---
        _add_col(c, "controlled_documents", "unit_id", "INTEGER")
        _add_col(c, "audit_findings", "unit_id", "INTEGER")
        _add_col(c, "capas", "unit_id", "INTEGER")
        _add_col(c, "audit_programs", "auditee_unit_ids", "JSON")
        _add_col(c, "capas", "verified_by", "INTEGER")
        _add_col(c, "capas", "verified_at", "VARCHAR DEFAULT ''")
        _add_col(c, "capas", "closed_by", "INTEGER")

        # --- ربط السجلات بدورة التدقيق السنوية (الدورة الأولى / الدورة الثانية) ---
        _add_col(c, "submissions", "cycle_id", "INTEGER")
        _add_col(c, "audit_programs", "cycle_id", "INTEGER")
        _add_col(c, "capas", "cycle_id", "INTEGER")

        c.execute(text("UPDATE units SET is_active=1 WHERE is_active IS NULL"))
        c.execute(text("UPDATE units SET must_change_password=0 WHERE must_change_password IS NULL"))
        # إلزام تغيير كلمة المرور لأي حساب ما زال على التجزئة القديمة
        c.execute(text(
            "UPDATE units SET must_change_password=1 "
            "WHERE password_hash IS NOT NULL AND password_hash <> '' "
            "AND password_hash NOT LIKE 'pbkdf2_sha256$%'"))
        c.execute(text("UPDATE submissions SET engine_score=score WHERE engine_score IS NULL"))
        c.execute(text("UPDATE submissions SET engine_reasons=reasons WHERE engine_reasons IS NULL"))
        c.execute(text("UPDATE submissions SET engine='legacy' WHERE engine IS NULL OR engine=''"))
        c.execute(text("UPDATE audit_programs SET auditee_unit_ids='[]' WHERE auditee_unit_ids IS NULL"))
        c.commit()

    # إنشاء الجداول الجديدة (جلسات، سجل تدقيق، إصدارات الوثائق)
    from database import Base
    Base.metadata.create_all(bind=engine)

    with engine.connect() as c:
        # --- ترحيل الربط بالاسم إلى المعرّف ---
        c.execute(text(
            "UPDATE capas SET unit_id=(SELECT u.id FROM units u "
            "WHERE u.name=capas.unit_name LIMIT 1) "
            "WHERE unit_id IS NULL AND TRIM(COALESCE(unit_name,''))<>''"))
        c.execute(text(
            "UPDATE audit_findings SET unit_id=(SELECT u.id FROM units u "
            "WHERE u.name=audit_findings.unit_name LIMIT 1) "
            "WHERE unit_id IS NULL AND TRIM(COALESCE(unit_name,''))<>''"))
        c.execute(text(
            "UPDATE controlled_documents SET unit_id=(SELECT u.id FROM units u "
            "WHERE u.name=controlled_documents.owner LIMIT 1) "
            "WHERE unit_id IS NULL AND TRIM(COALESCE(owner,''))<>''"))
        # إعادة بناء معرّفات النطاق في دورات التدقيق القديمة
        for row in c.execute(text(
                "SELECT id, auditee FROM audit_programs "
                "WHERE auditee_unit_ids IS NULL OR auditee_unit_ids='[]'")).fetchall():
            names = [n.strip() for n in re.split(r"[،,;]", row[1] or "") if n.strip()]
            ids = []
            for name in names:
                found = c.execute(text("SELECT id FROM units WHERE name=:n"),
                                  {"n": name}).fetchone()
                if found:
                    ids.append(found[0])
            c.execute(text("UPDATE audit_programs SET auditee_unit_ids=:v WHERE id=:i"),
                      {"v": json.dumps(ids), "i": row[0]})
        # مراجع فارغة لا تصلح مع قيد التفرد
        c.execute(text("UPDATE audit_programs SET ref='IA-'||id "
                       "WHERE ref IS NULL OR TRIM(ref)=''"))
        c.execute(text("UPDATE capas SET ref='CAPA-LEGACY-'||id "
                       "WHERE ref IS NULL OR TRIM(ref)=''"))

        # --- تهيئة دورتي التدقيق السنويتين وربط البيانات الحالية بالدورة الأولى 2026 ---
        existing_cycles = c.execute(text("SELECT COUNT(*) FROM audit_cycles")).scalar() or 0
        if existing_cycles == 0:
            c.execute(text(
                "INSERT INTO audit_cycles (code, academic_year, cycle_no, name, "
                "start_date, end_date, status, is_current, notes, created_at) VALUES "
                "('2025-2026-C1', '2025-2026', 1, "
                "'الدورة الأولى (الفصل الأول) — 2025/2026', "
                "'2025-10-01', '2026-02-28', 'نشطة', 1, "
                "'دورة التدقيق الداخلي الأولى للعام الأكاديمي 2025/2026', CURRENT_TIMESTAMP)"
            ))
            c.execute(text(
                "INSERT INTO audit_cycles (code, academic_year, cycle_no, name, "
                "start_date, end_date, status, is_current, notes, created_at) VALUES "
                "('2025-2026-C2', '2025-2026', 2, "
                "'الدورة الثانية (الفصل الثاني) — 2025/2026', "
                "'2026-03-01', '2026-08-31', 'مخططة', 0, "
                "'دورة التدقيق الداخلي الثانية للعام الأكاديمي 2025/2026', CURRENT_TIMESTAMP)"
            ))
        c1_row = c.execute(text(
            "SELECT id FROM audit_cycles WHERE is_current=1 ORDER BY id ASC LIMIT 1"
        )).fetchone() or c.execute(text(
            "SELECT id FROM audit_cycles ORDER BY id ASC LIMIT 1"
        )).fetchone()
        if c1_row:
            cid = c1_row[0]
            c.execute(text("UPDATE submissions SET cycle_id=:cid WHERE cycle_id IS NULL"), {"cid": cid})
            c.execute(text("UPDATE capas SET cycle_id=:cid WHERE cycle_id IS NULL"), {"cid": cid})
            c.execute(text("UPDATE audit_programs SET cycle_id=:cid WHERE cycle_id IS NULL"), {"cid": cid})
        c.commit()

    # فهارس الأداء والتفرد
    index_statements = [
        "CREATE INDEX IF NOT EXISTS ix_sub_unit_std_id ON submissions(unit_id, standard_id, id DESC)",
        "CREATE INDEX IF NOT EXISTS ix_sub_cycle_unit_std ON submissions(cycle_id, unit_id, standard_id, id DESC)",
        "CREATE INDEX IF NOT EXISTS ix_sub_deleted ON submissions(deleted_at)",
        "CREATE INDEX IF NOT EXISTS ix_sub_sha ON submissions(file_sha256)",
        "CREATE INDEX IF NOT EXISTS ix_sessions_unit ON sessions(unit_id)",
        "CREATE INDEX IF NOT EXISTS ix_auditlog_at ON audit_log(at)",
        "CREATE INDEX IF NOT EXISTS ix_capa_unit ON capas(unit_id)",
        "CREATE INDEX IF NOT EXISTS ix_capa_cycle ON capas(cycle_id)",
        "CREATE INDEX IF NOT EXISTS ix_finding_unit ON audit_findings(unit_id)",
    ]
    with engine.connect() as c:
        for stmt in index_statements:
            try:
                c.execute(text(stmt))
            except Exception:
                logger.warning("تعذّر إنشاء فهرس: %s", stmt)
        for stmt in (
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_capas_ref ON capas(ref)",
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_audit_ref ON audit_programs(ref)",
        ):
            try:
                c.execute(text(stmt))
            except Exception:
                logger.warning("تعذّر إنشاء فهرس فريد (قد توجد قيم مكررة): %s", stmt)
        c.commit()

    # مزامنة المعايير مع قوائم الفحص الرسمية (ZU/QP02F003) لكل جهة
    try:
        from seed import sync_standards

        stats = sync_standards()
        logger.info("مزامنة المعايير: %s", stats)
    except Exception:
        logger.exception("تعذّرت مزامنة المعايير مع القوائم الرسمية")

    # إزالة عمود كلمات المرور النصية المهجور (بعد التأكد من تفريغه)
    try:
        with engine.connect() as c:
            if "plain_password" in _table_cols(c, "units"):
                c.execute(text("UPDATE units SET plain_password='' "
                               "WHERE plain_password IS NOT NULL AND plain_password<>''"))
                c.execute(text("ALTER TABLE units DROP COLUMN plain_password"))
                c.commit()
    except Exception:
        logger.warning("تعذّر حذف العمود plain_password — يمكن حذفه يدويًا لاحقًا")


_migrate()
try:
    cleanup_cache()
except Exception:
    logger.exception("تعذّر تنظيف ذاكرة PDF عند الإقلاع")


def _eff(sub: Submission):
    """الحكم المعروض: حكم شعبة الإيزو يعلوي على تقييم المحرك."""
    return sub.final_status if sub.final_status else sub.status


DEBUG = os.getenv("ISO_DEBUG", "0").strip() == "1"
MAX_REQUEST_BYTES = int(os.getenv("ISO_MAX_REQUEST_MB", "30")) * 1024 * 1024

app = FastAPI(
    title="ZU ISO Audit System", version="2.1",
    docs_url="/docs" if DEBUG else None,
    redoc_url="/redoc" if DEBUG else None,
    openapi_url="/openapi.json" if DEBUG else None,
)


@app.middleware("http")
async def auth_header_bridge(request: Request, call_next):
    """يسمح بإرسال الرمز في ترويسة Authorization بدل الرابط."""
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        tok = auth.split(" ", 1)[1].strip()
        if tok:
            q = request.scope.get("query_string", b"")
            extra = ("&" if q else "") + "token=" + quote(tok, safe="")
            request.scope["query_string"] = q + extra.encode()
    _request_ip.set(_client_ip(request))
    return await call_next(request)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    if request.method in ("POST", "PUT", "PATCH"):
        raw_len = request.headers.get("content-length")
        try:
            if raw_len and int(raw_len) > MAX_REQUEST_BYTES:
                return JSONResponse(
                    {"detail": "حجم الطلب أكبر من الحد المسموح"}, status_code=413)
        except ValueError:
            pass
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    # CSP: الموارد المحلية فقط (الخطوط تُقدَّم محليًا)، مع سماح احتياطي لخطوط Google
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "img-src 'self' data: blob:; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' data: https://fonts.gstatic.com; "
        "script-src 'self'; "
        "connect-src 'self'; "
        "object-src 'none'; "
        "frame-ancestors 'self'; "
        "base-uri 'self'; "
        "form-action 'self'"
    )
    return response


@app.middleware("http")
async def error_logging(request: Request, call_next):
    try:
        return await call_next(request)
    except Exception:
        logger.error("خطأ غير معالج في %s %s\n%s", request.method,
                     request.url.path, traceback.format_exc())
        return JSONResponse(
            {"detail": "خطأ داخلي غير متوقع — سُجّل في سجل الخادم"},
            status_code=500)


# ---------------- security helpers ----------------
PASSWORD_MIN_LEN = 10
COMMON_PASSWORDS = {
    "123456", "12345678", "123456789", "password", "password1", "qwerty123",
    "admin123", "admin1234", "iso123", "it123", "welcome123", "11111111",
}
LOGIN_ATTEMPTS: dict[str, deque[float]] = defaultdict(deque)
LOGIN_MAX_ATTEMPTS = 8
LOGIN_WINDOW_SEC = 10 * 60
LOGIN_BLOCK_SEC = 15 * 60


def _hash_pw(pw: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt, 260_000)
    return "pbkdf2_sha256$260000$" + base64.b64encode(salt).decode() + "$" + base64.b64encode(dk).decode()


def _legacy_hash(pw: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", pw.encode(), b"zu-salt-v1", 100_000).hex()


def _verify_pw(pw: str, stored: str) -> bool:
    if not stored:
        return False
    if stored.startswith("pbkdf2_sha256$"):
        try:
            _, rounds_s, salt_b64, hash_b64 = stored.split("$", 3)
            rounds = int(rounds_s)
            salt = base64.b64decode(salt_b64.encode())
            expected = base64.b64decode(hash_b64.encode())
            got = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt, rounds)
            return hmac.compare_digest(got, expected)
        except Exception:
            return False
    try:
        return hmac.compare_digest(_legacy_hash(pw), stored)
    except Exception:
        return False


def validate_password_strength(pw: str, username: str = "", name: str = "") -> None:
    p = (pw or "").strip()
    if len(p) < PASSWORD_MIN_LEN:
        raise HTTPException(400, f"كلمة المرور يجب أن تكون {PASSWORD_MIN_LEN} أحرف على الأقل")
    if p.lower() in COMMON_PASSWORDS:
        raise HTTPException(400, "كلمة المرور ضعيفة/شائعة جدًا، اختر كلمة أقوى")
    if username and username.lower() in p.lower():
        raise HTTPException(400, "كلمة المرور يجب ألا تحتوي اسم المستخدم")
    if name and len(name.strip()) >= 3 and name.strip().lower() in p.lower():
        raise HTTPException(400, "كلمة المرور يجب ألا تحتوي اسم الجهة")
    classes = sum([
        bool(re.search(r"[a-z]", p)),
        bool(re.search(r"[A-Z]", p)),
        bool(re.search(r"\d", p)),
        bool(re.search(r"[^\w\s]", p)),
        bool(re.search(r"[\u0600-\u06FF]", p)),
    ])
    if classes < 3:
        raise HTTPException(400, "كلمة المرور يجب أن تحتوي 3 أنواع على الأقل: أحرف كبيرة/صغيرة، أرقام، رمز، أو حرف عربي")


def set_user_password(u: Unit, pw: str, username: str = "", name: str = "") -> None:
    validate_password_strength(pw, username=username or u.username, name=name or u.name)
    u.password_hash = _hash_pw(pw)
    u.plain_password = ""  # لا نخزن كلمات المرور كنص واضح


def _client_ip(req: Request | None) -> str:
    if not req or not req.client:
        return "unknown"
    return req.client.host or "unknown"


def _check_login_rate_limit(username: str, ip: str) -> None:
    now = time.time()
    key = f"{ip}:{username.lower().strip()}"
    q = LOGIN_ATTEMPTS[key]
    while q and now - q[0] > LOGIN_WINDOW_SEC:
        q.popleft()
    if len(q) >= LOGIN_MAX_ATTEMPTS and now - q[-1] < LOGIN_BLOCK_SEC:
        raise HTTPException(429, "محاولات دخول كثيرة. انتظر 15 دقيقة ثم حاول مرة أخرى")


def _register_login_failure(username: str, ip: str) -> None:
    LOGIN_ATTEMPTS[f"{ip}:{username.lower().strip()}"].append(time.time())


def _clear_login_failures(username: str, ip: str) -> None:
    LOGIN_ATTEMPTS.pop(f"{ip}:{username.lower().strip()}", None)


# ---------------- سجل التدقيق ----------------
def _log(db: Session, actor: Optional[Unit], action: str, entity: str = "",
         entity_id=None, detail: Optional[dict] = None) -> None:
    """إضافة سطر إلى سجل التدقيق الإداري (يُحفظ مع نفس المعاملة)."""
    try:
        db.add(AuditLog(
            actor_id=actor.id if actor else None,
            actor_name=((actor.name if actor else "") or "")[:200],
            action=action, entity=entity,
            entity_id="" if entity_id is None else str(entity_id)[:80],
            detail=(json.dumps(detail, ensure_ascii=False, default=str)[:4000]
                    if detail else ""),
            ip=_request_ip.get()[:80],
        ))
    except Exception:
        logger.exception("تعذّر كتابة سجل التدقيق")


# ---------------- auth ----------------
SESSION_DAYS = max(1, int(os.getenv("ISO_SESSION_DAYS", "7")))
DUMMY_HASH = _hash_pw("zu-dummy-password-not-used-123!")


def _token_hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def _token_sid(token: str) -> str:
    return (token or "").split(".", 1)[0]


def create_session(db: Session, u: Unit, request: Request | None = None) -> str:
    """ينشئ جلسة قابلة للإلغاء ويعيد الرمز مرة واحدة فقط."""
    sid = secrets.token_hex(16)
    secret = secrets.token_urlsafe(32)
    now = datetime.utcnow()
    db.add(UserSession(
        id=sid, unit_id=u.id, token_hash=_token_hash(secret),
        created_at=now, expires_at=now + timedelta(days=SESSION_DAYS),
        ip=_client_ip(request)[:80],
        user_agent=(request.headers.get("user-agent", "")[:300] if request else ""),
    ))
    db.flush()
    return f"{sid}.{secret}"


class LoginIn(BaseModel):
    username: str
    password: str


class ChangePwIn(BaseModel):
    current_password: str
    new_password: str


@app.post("/api/login")
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    username = (body.username or "").strip()
    ip = _client_ip(request)
    _check_login_rate_limit(username, ip)
    u = db.query(Unit).filter_by(username=username).first()
    if not u:
        # مقارنة وهمية لتقليل فرق الزمن بين مستخدم موجود وغير موجود
        _verify_pw(body.password, DUMMY_HASH)
    if not u or not _verify_pw(body.password, u.password_hash):
        _register_login_failure(username, ip)
        _log(db, None, "login_failed", "unit", username,
             {"username": username})
        db.commit()
        raise HTTPException(401, "اسم المستخدم أو كلمة المرور غير صحيحة")
    if not u.is_active:
        _log(db, None, "login_blocked", "unit", u.id,
             {"reason": "inactive"})
        db.commit()
        raise HTTPException(403, "هذا الحساب معطّل — راجع شعبة الأيزو")
    # ترقية تلقائية لأي تجزئة قديمة عند نجاح الدخول + إلزام التغيير
    if not (u.password_hash or "").startswith("pbkdf2_sha256$"):
        try:
            u.password_hash = _hash_pw(body.password)
            u.must_change_password = 1
        except Exception:
            db.rollback()
    u.last_login_at = datetime.utcnow()
    token = create_session(db, u, request)
    _clear_login_failures(username, ip)
    weak = (body.password or "").strip().lower() in COMMON_PASSWORDS or \
        len((body.password or "").strip()) < PASSWORD_MIN_LEN
    _log(db, u, "login", "session", _token_sid(token))
    db.commit()
    return {"token": token, "role": u.role, "name": u.name,
            "must_change_password": bool(u.must_change_password),
            "weak_password": weak, "expires_in_days": SESSION_DAYS}


@app.post("/api/logout")
def logout(token: str = "", db: Session = Depends(get_db)):
    sid = _token_sid(token)
    sess = db.get(UserSession, sid) if sid else None
    if sess and not sess.revoked_at:
        sess.revoked_at = datetime.utcnow()
        u = db.get(Unit, sess.unit_id)
        _log(db, u, "logout", "session", sid)
        db.commit()
    return {"ok": True}


@app.post("/api/change-password")
def change_password(body: ChangePwIn, token: str,
                    db: Session = Depends(get_db)):
    u = _current(token, db)
    if not _verify_pw(body.current_password, u.password_hash):
        raise HTTPException(400, "كلمة المرور الحالية غير صحيحة")
    if (body.new_password or "") == (body.current_password or ""):
        raise HTTPException(400, "كلمة المرور الجديدة يجب أن تختلف عن الحالية")
    set_user_password(u, body.new_password)
    u.must_change_password = 0
    sid = _token_sid(token)
    db.query(UserSession).filter(
        UserSession.unit_id == u.id,
        UserSession.id != sid,
        UserSession.revoked_at.is_(None),
    ).update({UserSession.revoked_at: datetime.utcnow()})
    _log(db, u, "change_password", "unit", u.id)
    db.commit()
    return {"ok": True}


def make_ticket(sid: str, uid: int, ttl_sec: int = 120) -> str:
    """تذكرة قصيرة العمر (دقيقتان) لفتح التقارير والتنزيلات دون وضع رمز الجلسة في الرابط."""
    payload = base64.urlsafe_b64encode(json.dumps({
        "sid": sid, "uid": uid, "exp": int(time.time()) + ttl_sec,
        "n": secrets.token_hex(4),
    }).encode("utf-8")).decode("ascii")
    sig = hmac.new(SECRET, payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"tkt.{payload}.{sig}"


@app.post("/api/ticket")
def issue_ticket(token: str, db: Session = Depends(get_db)):
    u = _current(token, db)
    sid = _token_sid(token)
    if token.startswith("tkt."):
        parts = token.split(".", 2)
        data = json.loads(base64.urlsafe_b64decode(parts[1]))
        sid = data.get("sid", "")
    return {"ticket": make_ticket(sid, u.id)}


# ---------------- unit endpoints ----------------
@app.get("/api/me")
def me(token: str, db: Session = Depends(get_db)):
    u = _current(token, db)
    return {"name": u.name, "role": u.role,
            "must_change_password": bool(u.must_change_password)}


def _current(token: str, db: Session) -> Unit:
    """تحقق صريح من الجلسة أو التذكرة قصيرة العمر — لا يعتمد على assert."""
    if not token or "." not in token:
        raise HTTPException(401, "الجلسة غير صالحة — سجل الدخول من جديد")
    if token.startswith("tkt."):
        parts = token.split(".", 2)
        if len(parts) != 3:
            raise HTTPException(401, "التذكرة غير صالحة")
        _, payload, sig = parts
        expected = hmac.new(SECRET, payload.encode("ascii"),
                            hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, sig):
            raise HTTPException(401, "التذكرة غير صالحة")
        try:
            data = json.loads(base64.urlsafe_b64decode(payload))
        except Exception:
            raise HTTPException(401, "التذكرة غير صالحة")
        if int(data.get("exp", 0)) < int(time.time()):
            raise HTTPException(401, "انتهت صلاحية رابط التقرير — افتحه من جديد")
        sess = db.get(UserSession, data.get("sid", ""))
        if not sess or sess.revoked_at is not None:
            raise HTTPException(401, "الجلسة منتهية أو ملغاة — سجل الدخول من جديد")
        if sess.expires_at and sess.expires_at < datetime.utcnow():
            raise HTTPException(401, "انتهت صلاحية الجلسة — سجل الدخول من جديد")
        u = db.get(Unit, sess.unit_id)
        if not u or not u.is_active:
            raise HTTPException(401, "المستخدم غير موجود أو معطّل")
        return u

    sid, secret = token.split(".", 1)
    if not sid or not secret:
        raise HTTPException(401, "الجلسة غير صالحة — سجل الدخول من جديد")
    sess = db.get(UserSession, sid)
    if not sess or sess.revoked_at is not None:
        raise HTTPException(401, "الجلسة منتهية أو ملغاة — سجل الدخول من جديد")
    if sess.expires_at and sess.expires_at < datetime.utcnow():
        raise HTTPException(401, "انتهت صلاحية الجلسة — سجل الدخول من جديد")
    if not hmac.compare_digest(sess.token_hash or "", _token_hash(secret)):
        raise HTTPException(401, "الجلسة غير صالحة — سجل الدخول من جديد")
    u = db.get(Unit, sess.unit_id)
    if not u or not u.is_active:
        raise HTTPException(401, "المستخدم غير موجود أو معطّل")
    return u


def _cycle_dict(c: AuditCycle, submissions_count: int = 0) -> dict:
    return {
        "id": c.id,
        "code": c.code or "",
        "academic_year": c.academic_year or "",
        "cycle_no": c.cycle_no or 1,
        "name": c.name or "",
        "start_date": c.start_date or "",
        "end_date": c.end_date or "",
        "status": c.status or "مخططة",
        "is_current": bool(c.is_current),
        "notes": c.notes or "",
        "submissions_count": submissions_count,
        "created_at": c.created_at.isoformat() if c.created_at else "",
    }


def _ensure_default_cycles(db: Session) -> AuditCycle:
    """ضمان وجود دورة تدقيق افتراضية واحدة على الأقل وإرجاع الدورة الحالية."""
    cur = (db.query(AuditCycle)
           .filter(AuditCycle.is_current == 1)
           .order_by(AuditCycle.id.desc())
           .first())
    if cur:
        return cur
    any_c = db.query(AuditCycle).order_by(AuditCycle.id.desc()).first()
    if any_c:
        any_c.is_current = 1
        if any_c.status == "مخططة":
            any_c.status = "نشطة"
        db.commit()
        return any_c
    c1 = AuditCycle(
        code="2025-2026-C1",
        academic_year="2025-2026",
        cycle_no=1,
        name="الدورة الأولى (الفصل الأول) — 2025/2026",
        start_date="2025-10-01",
        end_date="2026-02-28",
        status="نشطة",
        is_current=1,
        notes="دورة التدقيق الداخلي الأولى للعام الأكاديمي 2025/2026",
    )
    c2 = AuditCycle(
        code="2025-2026-C2",
        academic_year="2025-2026",
        cycle_no=2,
        name="الدورة الثانية (الفصل الثاني) — 2025/2026",
        start_date="2026-03-01",
        end_date="2026-08-31",
        status="مخططة",
        is_current=0,
        notes="دورة التدقيق الداخلي الثانية للعام الأكاديمي 2025/2026",
    )
    db.add_all([c1, c2])
    db.flush()
    db.query(Submission).filter(Submission.cycle_id.is_(None)).update(
        {Submission.cycle_id: c1.id}, synchronize_session=False)
    db.query(Capa).filter(Capa.cycle_id.is_(None)).update(
        {Capa.cycle_id: c1.id}, synchronize_session=False)
    db.query(AuditProgram).filter(AuditProgram.cycle_id.is_(None)).update(
        {AuditProgram.cycle_id: c1.id}, synchronize_session=False)
    db.commit()
    return c1


def _resolve_cycle(db: Session, cycle_id: Optional[int] = None) -> AuditCycle:
    """إرجاع الدورة المطلوبة أو الدورة النشطة افتراضياً."""
    default_c = _ensure_default_cycles(db)
    if cycle_id:
        c = db.get(AuditCycle, cycle_id)
        if not c:
            raise HTTPException(404, "دورة التدقيق المطلوبة غير موجودة")
        return c
    return default_c


def _sub_cycle_filter(cycle: AuditCycle, default_cycle_id: int):
    if cycle.id == default_cycle_id:
        return (Submission.cycle_id == cycle.id) | Submission.cycle_id.is_(None)
    return Submission.cycle_id == cycle.id


CYCLE_STATUSES = ("مخططة", "نشطة", "مغلقة")


class CycleIn(BaseModel):
    code: str = ""
    academic_year: str = "2025-2026"
    cycle_no: int = 1
    name: str
    start_date: str = ""
    end_date: str = ""
    status: str = "مخططة"
    is_current: bool = False
    notes: str = ""


@app.get("/api/cycles")
def list_cycles(token: str, db: Session = Depends(get_db)):
    _current(token, db)
    default_c = _ensure_default_cycles(db)
    rows = db.query(AuditCycle).order_by(
        AuditCycle.academic_year.desc(),
        AuditCycle.cycle_no.asc(),
        AuditCycle.id.asc(),
    ).all()
    counts = dict(
        db.query(Submission.cycle_id, func.count(Submission.id))
        .filter(Submission.deleted_at.is_(None))
        .group_by(Submission.cycle_id)
        .all()
    )
    null_count = counts.get(None, 0)
    return {
        "current_cycle_id": default_c.id,
        "cycles": [
            _cycle_dict(
                c,
                submissions_count=(counts.get(c.id, 0)
                                   + (null_count if c.id == default_c.id else 0)),
            )
            for c in rows
        ],
    }


@app.post("/api/admin/cycles")
def create_cycle(body: CycleIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    if body.status not in CYCLE_STATUSES:
        raise HTTPException(400, f"حالة الدورة غير صالحة. المسموح: {', '.join(CYCLE_STATUSES)}")
    if body.cycle_no not in (1, 2):
        raise HTTPException(400, "رقم الدورة يجب أن يكون 1 (الفصل الأول) أو 2 (الفصل الثاني)")
    ay = (body.academic_year or "").strip() or f"{datetime.utcnow().year}-{datetime.utcnow().year + 1}"
    code = (body.code or "").strip() or f"{ay}-C{body.cycle_no}"
    if db.query(AuditCycle).filter_by(code=code).first():
        raise HTTPException(400, f"رمز الدورة ({code}) مستخدم مسبقاً")
    name = (body.name or "").strip() or (
        f"الدورة {'الأولى (الفصل الأول)' if body.cycle_no == 1 else 'الثانية (الفصل الثاني)'} — {ay.replace('-', '/')}"
    )
    if body.is_current:
        db.query(AuditCycle).update({AuditCycle.is_current: 0}, synchronize_session=False)
    c = AuditCycle(
        code=code,
        academic_year=ay,
        cycle_no=body.cycle_no,
        name=name,
        start_date=(body.start_date or "").strip(),
        end_date=(body.end_date or "").strip(),
        status="نشطة" if body.is_current and body.status == "مخططة" else body.status,
        is_current=1 if body.is_current else 0,
        notes=(body.notes or "").strip()[:2000],
    )
    db.add(c)
    db.flush()
    _log(db, admin, "create_cycle", "cycle", c.id,
         {"code": c.code, "name": c.name, "status": c.status, "is_current": bool(c.is_current)})
    db.commit()
    db.refresh(c)
    return {"ok": True, "cycle": _cycle_dict(c)}


@app.put("/api/admin/cycles/{cid}")
def update_cycle(cid: int, body: CycleIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    c = db.get(AuditCycle, cid)
    if not c:
        raise HTTPException(404, "دورة التدقيق غير موجودة")
    if body.status not in CYCLE_STATUSES:
        raise HTTPException(400, f"حالة الدورة غير صالحة. المسموح: {', '.join(CYCLE_STATUSES)}")
    if body.cycle_no not in (1, 2):
        raise HTTPException(400, "رقم الدورة يجب أن يكون 1 أو 2")
    ay = (body.academic_year or "").strip() or c.academic_year
    code = (body.code or "").strip() or c.code
    existing = db.query(AuditCycle).filter(AuditCycle.code == code, AuditCycle.id != cid).first()
    if existing:
        raise HTTPException(400, f"رمز الدورة ({code}) مستخدم لدورة أخرى")
    if body.is_current:
        db.query(AuditCycle).filter(AuditCycle.id != cid).update(
            {AuditCycle.is_current: 0}, synchronize_session=False)
        c.is_current = 1
    elif not body.is_current and c.is_current:
        other = db.query(AuditCycle).filter(AuditCycle.id != cid).order_by(AuditCycle.id.desc()).first()
        if other:
            c.is_current = 0
            other.is_current = 1
    c.code = code
    c.academic_year = ay
    c.cycle_no = body.cycle_no
    c.name = (body.name or "").strip() or c.name
    c.start_date = (body.start_date or "").strip()
    c.end_date = (body.end_date or "").strip()
    c.status = body.status
    c.notes = (body.notes or "").strip()[:2000]
    _log(db, admin, "update_cycle", "cycle", c.id,
         {"code": c.code, "status": c.status, "is_current": bool(c.is_current)})
    db.commit()
    return {"ok": True, "cycle": _cycle_dict(c)}


@app.post("/api/admin/cycles/{cid}/activate")
def activate_cycle(cid: int, token: str, db: Session = Depends(get_db)):
    """تعيين دورة كدورة حالية افتراضية للنظام وفتحها للرفع إن كانت مخططة."""
    admin = _admin_guard(token, db)
    c = db.get(AuditCycle, cid)
    if not c:
        raise HTTPException(404, "دورة التدقيق غير موجودة")
    db.query(AuditCycle).update({AuditCycle.is_current: 0}, synchronize_session=False)
    c.is_current = 1
    if c.status == "مخططة":
        c.status = "نشطة"
    _log(db, admin, "activate_cycle", "cycle", c.id, {"code": c.code, "name": c.name})
    db.commit()
    return {"ok": True, "cycle": _cycle_dict(c)}


@app.get("/api/my/standards")
def my_standards(token: str, cycle_id: Optional[int] = None,
                 db: Session = Depends(get_db)):
    u = _current(token, db)
    default_c = _ensure_default_cycles(db)
    cycle = _resolve_cycle(db, cycle_id)
    cyc_filter = _sub_cycle_filter(cycle, default_c.id)
    out = []
    pairs = []
    active = Submission.deleted_at.is_(None)
    for st in u.standards:
        subs = (db.query(Submission)
                .filter(Submission.unit_id == u.id,
                        Submission.standard_id == st.id,
                        active, cyc_filter)
                .order_by(Submission.created_at.desc(), Submission.id.desc()).all())
        sub = subs[0] if subs else None
        learn = db.query(Learning).filter_by(standard_id=st.id).first()
        pairs.append((sub.final_status or (sub.status if sub else "no_evidence")
                      if sub else "no_evidence",
                      sub.score if sub else 0.0))
        fbs = ([{"from": _admin_name(db, f.admin_id), "message": f.message,
                 "at": f.created_at.isoformat(),
                 "correction": f.correction or None} for f in sub.feedbacks]
               if sub else [])
        history = [{"id": s.id, "file": s.filename,
                    "cycle_id": s.cycle_id or default_c.id,
                    "cycle_code": cycle.code,
                    "status": _eff(s),
                    "engine_status": (s.status if s.final_status
                                      and s.final_status != s.status else None),
                    "score": s.score,
                    "engine_score": s.engine_score,
                    "engine": s.engine or "",
                    "reasons": s.reasons,
                    "at": s.created_at.isoformat()} for s in subs]
        out.append({
            "id": st.id, "code": st.code, "title": st.title,
            "section": st.section, "questions": st.questions,
            "evidence": st.evidence, "approval": bool(st.approval_required),
            "status": _eff(sub) if sub else None,
            "engine_status": (sub.status if sub and sub.final_status
                              and sub.final_status != sub.status else None),
            "learned": bool(learn and learn.corrections_count),
            "learned_count": (learn.corrections_count
                              if learn and learn.corrections_count else 0),
            "score": sub.score if sub else None,
            "reasons": sub.reasons if sub else None,
            "last_file": sub.filename if sub else None,
            "last_at": sub.created_at.isoformat() if sub else None,
            "feedbacks": fbs,
            "submissions": history,
        })
    capa_cyc_filter = (
        (Capa.cycle_id == cycle.id) | Capa.cycle_id.is_(None)
        if cycle.id == default_c.id else (Capa.cycle_id == cycle.id)
    )
    unit_capas = [
        _capa_dict(c) for c in db.query(Capa).filter(
            ((Capa.unit_id == u.id)
             | (Capa.unit_id.is_(None) & (Capa.unit_name == u.name))),
            capa_cyc_filter,
        ).order_by(Capa.id.desc()).all()
    ]
    unit_findings = [
        {"id": f.id, "clause": f.clause, "finding_type": f.finding_type,
         "description": f.description, "status": f.status, "due_date": f.due_date}
        for f in db.query(AuditFinding).filter(
            (AuditFinding.unit_id == u.id)
            | (AuditFinding.unit_id.is_(None) & (AuditFinding.unit_name == u.name))
        ).order_by(AuditFinding.id.desc()).all()
    ]
    unit_docs = db.query(ControlledDocument).filter(
        (ControlledDocument.unit_id == u.id)
        | (ControlledDocument.unit_id.is_(None)
           & ((ControlledDocument.owner == u.name)
              | (ControlledDocument.owner == (u.section or ""))))
    ).count()
    return {
        "unit": u.name,
        "cycle": _cycle_dict(cycle),
        "progress": progress_of(pairs),
        "standards": out,
        "summary": {
            "docs_count": unit_docs,
            "findings": unit_findings,
            "capas": unit_capas,
            "open_capas": sum(1 for c in unit_capas if c["status"] != "مغلق"),
        },
    }


def _admin_name(db: Session, admin_id: int) -> str:
    a = db.get(Unit, admin_id)
    return a.name if a else "شعبة الايزو"


def _latest_sub_map(db: Session, unit_ids: Optional[List[int]] = None,
                    cycle_id: Optional[int] = None) -> dict:
    """أحدث تسليم غير محذوف لكل (جهة، معيار) ضمن الدورة المحددة باستعلام واحد بدل N+1."""
    default_c = _ensure_default_cycles(db)
    target_cycle = _resolve_cycle(db, cycle_id)
    q = db.query(Submission.unit_id.label("u"),
                 Submission.standard_id.label("s"),
                 func.max(Submission.id).label("mid")).filter(
        Submission.deleted_at.is_(None),
        _sub_cycle_filter(target_cycle, default_c.id),
    )
    if unit_ids:
        q = q.filter(Submission.unit_id.in_(unit_ids))
    sq = q.group_by(Submission.unit_id, Submission.standard_id).subquery()
    rows = db.query(Submission).join(sq, Submission.id == sq.c.mid).all()
    return {(r.unit_id, r.standard_id): r for r in rows}


MAX_UPLOAD_BYTES = int(os.getenv("ISO_MAX_UPLOAD_MB", "25")) * 1024 * 1024
ALLOWED_UPLOAD_EXT = {".pdf", ".docx"}


def _save_upload(upload: UploadFile, folder: str) -> dict:
    """حفظ آمن: اسم تخزين فريد، حد حجم، تحقق من النوع الفعلي، وبصمة SHA-256."""
    original = _safe_name(upload.filename or "file")
    ext = os.path.splitext(original)[1].lower()
    if ext not in ALLOWED_UPLOAD_EXT:
        raise HTTPException(400, "نوع الملف غير مسموح — المسموح: PDF أو DOCX فقط")
    os.makedirs(folder, exist_ok=True)
    stored = uuid.uuid4().hex + ext
    path = os.path.join(folder, stored)
    digest = hashlib.sha256()
    size = 0
    try:
        with open(path, "wb") as fh:
            while True:
                chunk = upload.file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        413, f"حجم الملف يتجاوز {MAX_UPLOAD_BYTES // (1024 * 1024)}MB")
                digest.update(chunk)
                fh.write(chunk)
        if size == 0:
            raise HTTPException(400, "الملف فارغ")
        with open(path, "rb") as fh:
            head = fh.read(8)
        if ext == ".pdf" and not head.startswith(b"%PDF"):
            raise HTTPException(400, "محتوى الملف لا يطابق صيغة PDF")
        if ext == ".docx" and not head.startswith(b"PK"):
            raise HTTPException(400, "محتوى الملف لا يطابق صيغة DOCX")
    except HTTPException:
        try:
            os.remove(path)
        except OSError:
            pass
        raise
    except Exception:
        try:
            os.remove(path)
        except OSError:
            pass
        raise HTTPException(500, "تعذّر حفظ الملف")
    return {"filename": original, "path": path, "sha256": digest.hexdigest(),
            "size": size}


@app.post("/api/upload/{standard_id}", response_model=None)
async def upload(standard_id: int, token: str = Form(...),
                 file: UploadFile = File(...),
                 cycle_id: Optional[int] = Form(None),
                 db: Session = Depends(get_db)):
    u = _current(token, db)
    st = _unit_standard(db, u, standard_id)
    default_c = _ensure_default_cycles(db)
    cycle = _resolve_cycle(db, cycle_id)
    if cycle.status == "مغلقة":
        raise HTTPException(
            400, f"دورة التدقيق ({cycle.name}) مغلقة ومؤرشفة — لا يمكن رفع ملفات جديدة فيها")
    saved = _save_upload(file, os.path.join(UPLOAD_DIR, str(u.id), str(st.id)))
    # ذاكرة التعلم لهذا البند (من تصحيحات شعبة الإيزو السابقة)
    learn = db.query(Learning).filter_by(standard_id=st.id).first()
    rejected_hashes = [s.file_sha256 for s in db.query(Submission)
                       .filter(Submission.unit_id == u.id,
                               Submission.standard_id == st.id,
                               _sub_cycle_filter(cycle, default_c.id),
                               Submission.final_status == "غير مطابق",
                               Submission.file_sha256.isnot(None)).all()
                       if s.file_sha256]
    try:
        result = analyze(saved["path"], st, learn=learn,
                         rejected_hashes=rejected_hashes)
    except Exception:
        try:
            os.remove(saved["path"])
        except OSError:
            pass
        logger.exception("فشل تحليل الملف للجهة %s / البند %s", u.id, st.id)
        raise HTTPException(500, "تعذّر تحليل الملف — أعد المحاولة أو راجع شعبة الأيزو")
    sub = Submission(
        unit_id=u.id, standard_id=st.id, cycle_id=cycle.id,
        filename=saved["filename"],
        filepath=saved["path"], file_sha256=saved["sha256"],
        status=result["status"], score=result["score"],
        engine_score=result["score"], reasons=result["reasons"],
        engine_reasons=result["reasons"],
        engine=result.get("engine", "local"),
        engine_model=result.get("model", ""),
        prompt_hash=result.get("prompt_hash", ""),
    )
    db.add(sub)
    db.flush()
    _log(db, u, "upload_evidence", "submission", sub.id,
         {"standard": st.code, "file": saved["filename"],
          "cycle": cycle.code, "size": saved["size"], "status": sub.status})
    db.commit()
    return {"ok": True, "result": result, "submissionId": sub.id,
            "cycle": _cycle_dict(cycle)}


def _unit_standard(db: Session, u: Unit, sid: int) -> Standard:
    st = db.get(Standard, sid)
    if not st or st not in u.standards:
        raise HTTPException(404, "المعيار غير مرتبط بهذه الجهة")
    return st


def _safe_name(name: str) -> str:
    base = os.path.basename((name or "").replace("\\", "/"))
    base = re.sub(r"[^A-Za-z0-9._\- \u0600-\u06FF]", "_", base).strip(" .")
    return base[:180] or ("file_" + str(int(time.time())))


@app.delete("/api/submission/{sub_id}")
def delete_submission(sub_id: int, token: str, reason: str = "",
                      db: Session = Depends(get_db)):
    """حذف منطقي فقط: يبقى الملف والسجل وسجل التدقيق للتقارير الرسمية."""
    u = _current(token, db)
    sub = db.get(Submission, sub_id)
    if not sub:
        raise HTTPException(404, "الملف أو التسليم غير موجود")
    # التأكد من الصلاحية: صاحب الملف أو مدير شعبة الإيزو
    if u.role != "admin" and sub.unit_id != u.id:
        raise HTTPException(403, "غير مصرح بحذف ملف جهة أخرى")
    if sub.cycle_id:
        cyc = db.get(AuditCycle, sub.cycle_id)
        if cyc and cyc.status == "مغلقة" and u.role != "admin":
            raise HTTPException(400, f"دورة التدقيق ({cyc.name}) مغلقة — لا يمكن حذف ملفاتها")
    if sub.deleted_at:
        return {"ok": True, "soft_deleted": True, "deleted_id": sub_id,
                "already": True}
    sub.deleted_at = datetime.utcnow()
    sub.deleted_by = u.id
    sub.delete_reason = ((reason or "").strip()[:500] or
                         ("حذف من واجهة الجهة" if u.role != "admin"
                          else "حذف إداري"))
    _log(db, u, "delete_evidence", "submission", sub.id,
         {"file": sub.filename, "reason": sub.delete_reason,
          "soft": True})
    db.commit()
    return {"ok": True, "soft_deleted": True, "deleted_id": sub_id}


@app.get("/api/submission/{sub_id}/download")
def download_submission(sub_id: int, token: str, db: Session = Depends(get_db)):
    u = _current(token, db)
    sub = db.get(Submission, sub_id)
    if not sub:
        raise HTTPException(404, "الملف غير موجود")
    if u.role != "admin" and sub.unit_id != u.id:
        raise HTTPException(403, "غير مصرح بتحميل هذا الملف")
    if not sub.filepath or not os.path.exists(sub.filepath):
        raise HTTPException(404, "الملف غير موجود على السيرفر")
    return FileResponse(path=sub.filepath, filename=sub.filename)


# ---------------- official quality templates (ISO 21001:2025) ----------------
TEMPLATES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "templates")

@app.get("/api/templates")
def list_templates():
    return {
        "templates": [
            {
                "id": "paper-ar",
                "code": "ZU/QP45F005",
                "title": "أنموذج تقييم امتحان ورقي (عربي)",
                "filename": "ZU-QP45F005-Paper-Exam-Form.docx",
                "format": "Word (.docx)",
                "version": "الإصدار: 00 | 13/10/2025",
                "standards": ["C2"],
                "url": "/api/templates/ZU-QP45F005-Paper-Exam-Form.docx/download"
            },
            {
                "id": "elec-ar",
                "code": "ZU/QP45F006",
                "title": "أنموذج تقييم امتحان إلكتروني (عربي)",
                "filename": "ZU-QP45F006-Electronic-Exam-Form.docx",
                "format": "Word (.docx)",
                "version": "الإصدار: 00 | 13/10/2025",
                "standards": ["C2"],
                "url": "/api/templates/ZU-QP45F006-Electronic-Exam-Form.docx/download"
            },
            {
                "id": "both-en",
                "code": "ZU/QP45",
                "title": "Exam Evaluation Forms (Paper & Electronic - English)",
                "filename": "ZU-QP45-Exam-Evaluation-Forms-EN.docx",
                "format": "Word (.docx)",
                "version": "Issue: 00 | 13/10/2025",
                "standards": ["C2"],
                "url": "/api/templates/ZU-QP45-Exam-Evaluation-Forms-EN.docx/download"
            }
        ]
    }


@app.get("/api/templates/{filename}/download")
def download_template(filename: str):
    allowed = {
        "ZU-QP45F006-Electronic-Exam-Form.docx": "ZU-QP45F006 نموذج تقييم امتحان إلكتروني (معتمد).docx",
        "ZU-QP45F005-Paper-Exam-Form.docx": "ZU-QP45F005 نموذج تقييم امتحان ورقي (معتمد).docx",
        "ZU-QP45-Exam-Evaluation-Forms-EN.docx": "ZU-QP45 Forms for Exam Evaluation (Approved).docx"
    }
    if filename not in allowed:
        raise HTTPException(404, "النموذج غير موجود")
    filepath = os.path.join(TEMPLATES_DIR, filename)
    if not os.path.exists(filepath):
        # Check static/templates as fallback
        alt_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "templates", filename)
        if os.path.exists(alt_path):
            filepath = alt_path
        else:
            raise HTTPException(404, "ملف النموذج غير موجود على الخادم")
    return FileResponse(
        path=filepath,
        filename=allowed[filename],
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )



# ---------------- admin endpoints ----------------
@app.get("/api/admin/units")
def admin_units(token: str, cycle_id: Optional[int] = None,
                db: Session = Depends(get_db)):
    u = _current(token, db)
    if u.role != "admin":
        raise HTTPException(403, "هذه الشاشة لشعبة الايزو فقط")
    units = db.query(Unit).filter_by(role="unit").all()
    latest = _latest_sub_map(db, [x.id for x in units], cycle_id=cycle_id)
    out = []
    for unit in units:
        best = []
        for st in unit.standards:
            sub = latest.get((unit.id, st.id))
            best.append((_eff(sub) if sub else "no_evidence",
                         sub.score if sub else 0.0))
        counts = {"مطابق": 0, "ملاحظات": 0, "غير مطابق": 0, "غير مقروء": 0,
                  "no_evidence": 0}
        for s, _ in best:
            counts[s if s in counts else "no_evidence"] += 1
        out.append({"id": unit.id, "name": unit.name, "username": unit.username,
                    "section": unit.section or ("كليات" if unit.name.startswith("كلية") else "مشترك"),
                    "standards": len(unit.standards), "progress":
                    progress_of(best), "counts": counts,
                    "is_active": bool(unit.is_active)})
    return out


class AddUnitIn(BaseModel):
    name: str
    username: str
    password: str
    section: str

    @field_validator("password")
    @classmethod
    def _pw(cls, v: str) -> str:
        if len((v or "").strip()) < PASSWORD_MIN_LEN:
            raise ValueError(f"كلمة المرور يجب أن تكون {PASSWORD_MIN_LEN} أحرف على الأقل")
        return v


@app.post("/api/admin/units")
@app.post("/api/admin/users")
def add_unit(body: AddUnitIn, token: str, db: Session = Depends(get_db)):
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403, "شعبة الايزو فقط تضيف جهات")
    if body.section not in SECTION_NAMES:
        raise HTTPException(400, "القسم غير معروف")
    uname = body.username.strip()
    name = body.name.strip()
    if not uname or not name:
        raise HTTPException(400, "اسم الجهة واسم المستخدم مطلوبان")
    if db.query(Unit).filter_by(username=uname).first():
        raise HTTPException(400, "اسم المستخدم مستخدم مسبقاً")
    if db.query(Unit).filter_by(name=name).first():
        raise HTTPException(400, "اسم الجهة مسجل مسبقاً")
    unit = Unit(name=name, username=uname, section=body.section, is_active=1)
    set_user_password(unit, body.password, username=unit.username, name=unit.name)
    db.add(unit)
    db.flush()
    ids = [s.id for s in db.query(Standard).filter(
        Standard.section.in_(["مشترك", body.section])).all()]
    unit.standards = [db.get(Standard, i) for i in ids]
    _log(db, admin, "create_user", "unit", unit.id,
         {"name": unit.name, "username": unit.username, "section": unit.section})
    db.commit()
    return {"ok": True, "id": unit.id}


class UpdateUserIn(BaseModel):
    name: Optional[str] = None
    username: Optional[str] = None
    password: Optional[str] = None
    section: Optional[str] = None
    role: Optional[str] = None
    is_active: Optional[bool] = None

    @field_validator("password")
    @classmethod
    def _pw(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and len(v.strip()) < PASSWORD_MIN_LEN:
            raise ValueError(f"كلمة المرور يجب أن تكون {PASSWORD_MIN_LEN} أحرف على الأقل")
        return v


@app.get("/api/admin/users")
def get_all_users(token: str, cycle_id: Optional[int] = None,
                  db: Session = Depends(get_db)):
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403, "شعبة الايزو فقط تطلع على إدارة المستخدمين")
    users = db.query(Unit).order_by(Unit.id.asc()).all()
    latest = _latest_sub_map(db, [u.id for u in users], cycle_id=cycle_id)
    out = []
    for u in users:
        prog = 0.0
        if u.role == "unit" and u.standards:
            best = []
            for st in u.standards:
                sub = latest.get((u.id, st.id))
                best.append((_eff(sub) if sub else "no_evidence",
                             sub.score if sub else 0.0))
            prog = progress_of(best)
        out.append({
            "id": u.id,
            "name": u.name,
            "username": u.username,
            "password": "",
            "has_password": bool(u.password_hash),
            "section": u.section or ("شعبة الايزو" if u.role == "admin" else "مشترك"),
            "role": u.role,
            "is_active": bool(u.is_active),
            "must_change_password": bool(u.must_change_password),
            "last_login_at": (u.last_login_at.strftime("%Y-%m-%d %H:%M")
                              if u.last_login_at else ""),
            "standards_count": len(u.standards),
            "progress": prog,
            "created_at": u.created_at.strftime("%Y-%m-%d %H:%M") if u.created_at else "",
        })
    return out


@app.put("/api/admin/users/{uid}")
def update_user(uid: int, body: UpdateUserIn, token: str, db: Session = Depends(get_db)):
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403, "شعبة الايزو فقط تعدل بيانات المستخدمين")
    target = db.get(Unit, uid)
    if not target:
        raise HTTPException(404, "المستخدم غير موجود")
    changes: dict = {}

    if body.username and body.username.strip() != target.username:
        new_user = body.username.strip()
        existing = db.query(Unit).filter(Unit.username == new_user, Unit.id != uid).first()
        if existing:
            raise HTTPException(400, "اسم المستخدم مستخدم مسبقاً من قبل جهة أخرى")
        changes["username"] = [target.username, new_user]
        target.username = new_user

    if body.name and body.name.strip() != target.name:
        new_name = body.name.strip()
        old_name = target.name
        existing = db.query(Unit).filter(Unit.name == new_name, Unit.id != uid).first()
        if existing:
            raise HTTPException(400, "اسم الجهة مسجل مسبقاً")
        target.name = new_name
        # مزامنة نصوص العرض في كل السجلات المرتبطة (المرجع الحقيقي unit_id)
        db.query(Capa).filter(Capa.unit_id == target.id).update(
            {Capa.unit_name: new_name}, synchronize_session=False)
        db.query(Capa).filter(Capa.unit_id.is_(None),
                              Capa.unit_name == old_name).update(
            {Capa.unit_name: new_name}, synchronize_session=False)
        db.query(Capa).filter(Capa.owner == old_name).update(
            {Capa.owner: new_name}, synchronize_session=False)
        db.query(AuditFinding).filter(AuditFinding.unit_id == target.id).update(
            {AuditFinding.unit_name: new_name}, synchronize_session=False)
        db.query(AuditFinding).filter(AuditFinding.unit_id.is_(None),
                                      AuditFinding.unit_name == old_name).update(
            {AuditFinding.unit_name: new_name}, synchronize_session=False)
        db.query(ControlledDocument).filter(
            ControlledDocument.unit_id == target.id,
            ControlledDocument.owner == old_name).update(
            {ControlledDocument.owner: new_name}, synchronize_session=False)
        db.query(ControlledDocument).filter(
            ControlledDocument.unit_id.is_(None),
            ControlledDocument.owner == old_name).update(
            {ControlledDocument.owner: new_name}, synchronize_session=False)
        # نصوص نطاق دورات التدقيق (عرض فقط) + إضافة المعرّف إن لزم
        for a in db.query(AuditProgram).all():
            touched = False
            if old_name in (a.auditee or ""):
                a.auditee = (a.auditee or "").replace(old_name, new_name)
                touched = True
            if old_name in (a.scope or ""):
                a.scope = (a.scope or "").replace(old_name, new_name)
                touched = True
            if touched:
                ids = list(a.auditee_unit_ids or [])
                if target.id not in ids:
                    ids.append(target.id)
                a.auditee_unit_ids = ids
        changes["name"] = [old_name, new_name]

    if body.password and body.password.strip():
        set_user_password(target, body.password.strip(),
                          username=target.username, name=target.name)
        target.must_change_password = 1
        changes["password"] = "reset"

    if body.role and body.role in ["admin", "unit"]:
        if target.username == "iso" and body.role != "admin":
            raise HTTPException(400, "لا يمكن تغيير رتبة حساب مسؤول النظام الرئيسي")
        if target.role != body.role:
            changes["role"] = [target.role, body.role]
            target.role = body.role

    if body.section:
        sec = body.section.strip()
        if sec in SECTION_NAMES:
            if target.section != sec and target.role == "unit":
                changes["section"] = [target.section, sec]
                target.section = sec
                ids = [s.id for s in db.query(Standard).filter(
                    Standard.section.in_(["مشترك", sec])).all()]
                target.standards = [db.get(Standard, i) for i in ids]
            else:
                target.section = sec
        elif target.role == "admin":
            target.section = sec

    if body.is_active is not None and bool(body.is_active) != bool(target.is_active):
        if target.username == "iso" and not body.is_active:
            raise HTTPException(400, "لا يمكن تعطيل حساب مسؤول النظام الرئيسي")
        target.is_active = 1 if body.is_active else 0
        changes["is_active"] = bool(body.is_active)
        if not body.is_active:
            db.query(UserSession).filter(
                UserSession.unit_id == target.id,
                UserSession.revoked_at.is_(None)).update(
                {UserSession.revoked_at: datetime.utcnow()})

    if changes:
        _log(db, admin, "update_user", "unit", target.id, changes)
    db.commit()
    return {"ok": True, "user": {
        "id": target.id, "name": target.name, "username": target.username,
        "password": "", "section": target.section, "role": target.role,
        "is_active": bool(target.is_active),
        "must_change_password": bool(target.must_change_password),
    }}


@app.delete("/api/admin/users/{uid}")
def delete_user(uid: int, token: str, db: Session = Depends(get_db)):
    """تعطيل الحساب لا حذفه — تبقى كل سجلات التدقيق والأدلة محفوظة."""
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403, "شعبة الايزو فقط تعطّل المستخدمين")
    if admin.id == uid:
        raise HTTPException(400, "لا يمكنك تعطيل الحساب الذي تستخدمه حالياً")
    target = db.get(Unit, uid)
    if not target:
        raise HTTPException(404, "الجهة غير موجودة")
    if target.username == "iso":
        raise HTTPException(400, "حساب مسؤول النظام الرئيسي لا يمكن تعطيله")
    target.is_active = 0
    target.must_change_password = 1
    db.query(UserSession).filter(
        UserSession.unit_id == uid,
        UserSession.revoked_at.is_(None)).update(
        {UserSession.revoked_at: datetime.utcnow()})
    _log(db, admin, "deactivate_user", "unit", uid, {"name": target.name})
    db.commit()
    return {"ok": True, "deactivated_id": uid, "name": target.name,
            "soft": True}


SECTION_NAMES = [
    "كليات", "كليات وعمادات", "مكتبة", "مركز الحاسوب", "المركز الصحي",
    "القبول والتسجيل", "المشتريات", "دائرة اللوازم والمشتريات",
    "البحث العلمي", "عمادة البحث العلمي", "ديوان الرئاسة", "ديوان رئاسة الجامعة",
    "الموارد البشرية", "دائرة الخدمات", "مركز التعليم المستمر", "الدراسات العليا",
    "إداري ومراكز", "دراسات وبحث علمي", "جودة وتطوير"
]


@app.get("/api/admin/unit/{uid}")
def admin_unit_detail(uid: int, token: str, cycle_id: Optional[int] = None,
                      db: Session = Depends(get_db)):
    u = _current(token, db)
    if u.role != "admin":
        raise HTTPException(403, "مخصصة لشعبة الايزو")
    unit = db.get(Unit, uid)
    if not unit or unit.role != "unit":
        raise HTTPException(404, "جهة غير موجودة")
    default_c = _ensure_default_cycles(db)
    cycle = _resolve_cycle(db, cycle_id)
    cyc_filter = _sub_cycle_filter(cycle, default_c.id)
    out = []
    total = []
    for st in unit.standards:
        all_subs = (db.query(Submission)
                    .filter(Submission.unit_id == unit.id,
                            Submission.standard_id == st.id,
                            cyc_filter)
                    .order_by(Submission.id.desc()).all())
        subs = [s for s in all_subs if not s.deleted_at]
        total.append((_eff(subs[0]) if subs else "no_evidence",
                      subs[0].score if subs else 0.0))
        learn = db.query(Learning).filter_by(standard_id=st.id).first()
        out.append({
            "id": st.id, "code": st.code, "title": st.title,
            "section": st.section, "evidence": st.evidence,
            "questions": st.questions or [],
            "keywords": st.keywords or [],
            "approval": bool(st.approval_required),
            "status": _eff(subs[0]) if subs else None,
            "engine_status": (subs[0].status if subs and subs[0].final_status
                              and subs[0].final_status != subs[0].status
                              else None),
            "learned": {"count": learn.corrections_count,
                        "strictness": round(learn.strictness * 100)}
                       if learn and learn.corrections_count else None,
            "score": subs[0].score if subs else None,
            "engine_score": subs[0].engine_score if subs else None,
            "history": [{"id": s.id, "file": s.filename,
                         "cycle_id": s.cycle_id or default_c.id,
                         "cycle_code": cycle.code,
                         "status": _eff(s),
                         "engine_status": (s.status if s.final_status
                                           and s.final_status != s.status
                                           else None),
                         "score": s.score,
                         "engine_score": s.engine_score,
                         "engine": s.engine or "",
                         "reasons": s.reasons,
                         "at": s.created_at.isoformat(),
                         "deleted": bool(s.deleted_at),
                         "delete_reason": s.delete_reason or "",
                         "feedbacks": [{"from": _admin_name(db, f.admin_id),
                                        "message": f.message,
                                        "correction": f.correction or None}
                                       for f in s.feedbacks]}
                        for s in all_subs[:8]]})
    return {"unit": {"id": unit.id, "name": unit.name, "section": unit.section},
            "cycle": _cycle_dict(cycle),
            "progress": progress_of(total), "standards": out}


def _finding_summary(reasons) -> str:
    """وصف موجز لعدم المطابقة مستخرج من حيثيات التقييم (الفجوات أولاً)."""
    items = [str(r).strip() for r in (reasons or []) if str(r).strip()]
    for label in ("حالات عدم المطابقة", "قصور في", "الأدلة الموضوعية", "حكم التدقيق"):
        for item in items:
            if item.startswith(label):
                return item.split(":", 1)[-1].strip()[:400]
    return "; ".join(items[:2])[:400]


def _sync_decision_integration(db: Session, sub: Submission, status: str,
                               score: Optional[float] = None,
                               reasons: Optional[List[str]] = None,
                               note: str = "") -> None:
    """مزامنة قرار شعبة الأيزو عبر أحدث تسليم للمعيار + التكامل التلقائي مع سجل NC/CAPA."""
    default_c = _ensure_default_cycles(db)
    target_cycle = _resolve_cycle(db, sub.cycle_id)
    latest = (db.query(Submission)
              .filter(Submission.unit_id == sub.unit_id,
                      Submission.standard_id == sub.standard_id,
                      _sub_cycle_filter(target_cycle, default_c.id),
                      Submission.deleted_at.is_(None))
              .order_by(Submission.id.desc()).first())
    if latest and latest.id != sub.id:
        latest.final_status = status
        if score is not None:
            latest.score = round(score, 1)
        if reasons:
            latest.reasons = reasons

    unit = db.get(Unit, sub.unit_id)
    std = db.get(Standard, sub.standard_id)
    if not unit or not std:
        return

    existing_open = (db.query(Capa)
                     .filter(
                         (Capa.unit_id == unit.id)
                         | (Capa.unit_id.is_(None) & (Capa.unit_name == unit.name)),
                         Capa.clause == std.code,
                         Capa.status.notin_(["مغلق", "مغلقة"]))
                     .order_by(Capa.id.desc()).first())
    if status == "غير مطابق":
        if not existing_open:
            prob = (note or _finding_summary(sub.reasons)
                    or f"عدم مطابقة في المعيار {std.code}: {std.title}")
            db.add(Capa(
                ref=_next_ref(db, Capa, "CAPA"),
                source="تقييم أدلة",
                unit_id=unit.id,
                unit_name=unit.name,
                cycle_id=target_cycle.id,
                clause=std.code,
                nc_type="NC بسيطة",
                problem=prob[:400],
                owner=unit.name,
                status="مفتوح",
            ))
    elif status == "مطابق" and existing_open and existing_open.source == "تقييم أدلة":
        existing_open.status = "مغلق"
        if not (existing_open.root_cause or "").strip():
            existing_open.root_cause = "نقص/عدم اكتمال الدليل في التسليم السابق"
        if not (existing_open.corrective_action or "").strip():
            existing_open.corrective_action = f"رفع دليل مستوفٍ للمعيار {std.code}"
        if not (existing_open.evidence or "").strip():
            existing_open.evidence = sub.filename or "دليل معتمد على المنصة"
        existing_open.effectiveness = "تم التحقق من المطابقة واعتماد الدليل من شعبة الأيزو"
        existing_open.closed_at = datetime.utcnow().strftime("%Y-%m-%d")
        existing_open.updated_at = datetime.utcnow()


class FeedbackIn(BaseModel):
    submission_id: int
    message: str
    correction: str = ""


@app.post("/api/admin/feedback")
def add_fbk(token: str,
            body: Optional[FeedbackIn] = None,
            submission_id: Optional[int] = None,
            message: str = "",
            correction: str = "",
            db: Session = Depends(get_db)):
    """تغذية راجعة (تقبل JSON أو معاملات الاستعلام للتوافق).

    عند تحديد correction (الحكم الصحيح):
    1) تعديل الحكم المعروض فوراً — حكم شعبة الإيزو يعلوي (مع حفظ درجة المحرك الأصلية).
    2) مزامنة الحكم مع أحدث تسليم للمعيار ومع سجل CAPA والتقارير.
    3) تدريب ذاكرة التعلم لهذا البند.
    """
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403, "التغذية الراجعة من شعبة الإيزو فقط")
    sid = body.submission_id if body else submission_id
    msg = (body.message if body else message) or ""
    corr = (body.correction if body else correction) or ""
    if not sid:
        raise HTTPException(400, "معرّف التسليم مطلوب")
    if len(msg) > 4000:
        raise HTTPException(400, "نص الملاحظة طويل جداً (الحد 4000 حرف)")
    sub = db.get(Submission, sid)
    if not sub:
        raise HTTPException(404, "تسليم غير موجود")
    db.add(Feedback(submission_id=sid, admin_id=admin.id,
                    message=msg, correction=corr or None))
    if corr in ("مطابق", "ملاحظات", "غير مطابق"):
        if sub.engine_score is None:
            sub.engine_score = sub.score
        if not sub.engine_reasons:
            sub.engine_reasons = sub.reasons
        sub.final_status = corr
        if corr == "مطابق" and (sub.score or 0.0) < 80.0:
            sub.score = 100.0
        elif corr == "ملاحظات" and (sub.score or 0.0) in (0.0, 100.0):
            sub.score = 40.0
        elif corr == "غير مطابق" and (sub.score or 0.0) > 30.0:
            sub.score = 0.0
        _sync_decision_integration(db, sub, corr, score=sub.score, note=msg)
        learn = db.query(Learning).filter_by(
            standard_id=sub.standard_id).first()
        if not learn:
            learn = Learning(standard_id=sub.standard_id,
                             strictness=0.0, corrections_count=0)
            db.add(learn)
        learn.corrections_count += 1
        if corr == "غير مطابق":
            learn.strictness = min(0.30, learn.strictness + 0.15)
        elif corr == "مطابق":
            learn.strictness = max(0.0, learn.strictness - 0.05)
        learn.updated_at = datetime.utcnow()
    _log(db, admin, "feedback", "submission", sid,
         {"correction": corr or None, "message": msg[:200]})
    db.commit()
    learn_entry = db.query(Learning).filter_by(standard_id=sub.standard_id).first()
    return {"ok": True, "applied_correction": corr or None,
            "learn_count": learn_entry.corrections_count if learn_entry else 0}


class EvaluationUpdateIn(BaseModel):
    submission_id: int
    status: str                         # مطابق / ملاحظات / غير مطابق
    score: float                        # 0.0 - 100.0
    evaluation: str = ""                # أسباب وحيثيات التقييم وتوجيه الـ AI
    reasons: Optional[List[str]] = None  # قائمة بنود التقييم كاملة ومعدلة بالتفصيل


@app.post("/api/admin/evaluation")
def update_evaluation(body: EvaluationUpdateIn, token: str, db: Session = Depends(get_db)):
    """تعديل التقييم (الحكم والنسبة والأسباب) من مسؤول الأيزو مع حفظ درجة المحرك الأصلية."""
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403, "تعديل التقييم وتدريب الـ AI متاح لشعبة الأيزو فقط")
    sub = db.get(Submission, body.submission_id)
    if not sub:
        raise HTTPException(404, "التسليم غير موجود")

    status = body.status
    if status not in ("مطابق", "ملاحظات", "غير مطابق"):
        raise HTTPException(400, "الحالة يجب أن تكون: مطابق، ملاحظات، أو غير مطابق")
    if len(body.evaluation or "") > 8000:
        raise HTTPException(400, "نص التقييم يتجاوز الحد المسموح")

    if sub.engine_score is None:
        sub.engine_score = sub.score
    if not sub.engine_reasons:
        sub.engine_reasons = sub.reasons

    old_status, old_score = _eff(sub), sub.score
    score = max(0.0, min(100.0, float(body.score)))
    sub.final_status = status
    sub.score = round(score, 1)

    eval_text = ""
    if body.reasons is not None:
        cleaned = [r.strip()[:1000] for r in body.reasons if r and r.strip()][:30]
        if cleaned:
            sub.reasons = cleaned
            eval_text = "\n".join(cleaned)
    elif body.evaluation.strip():
        eval_text = body.evaluation.strip()
        lines = [l.strip()[:1000] for l in eval_text.splitlines() if l.strip()][:30]
        if lines:
            sub.reasons = lines

    if eval_text:
        summary_eval = (sub.reasons[0] if sub.reasons else eval_text)[:180]
        db.add(Feedback(submission_id=sub.id, admin_id=admin.id,
                        message=f"تعديل التقييم إلى [{status} ({score}%)]: {summary_eval}",
                        correction=status))
    else:
        db.add(Feedback(submission_id=sub.id, admin_id=admin.id,
                        message=f"اعتماد القرار النهائي: {status} ({score}%)",
                        correction=status))

    _sync_decision_integration(
        db, sub, status, score=score, reasons=sub.reasons, note=eval_text
    )

    learn = db.query(Learning).filter_by(standard_id=sub.standard_id).first()
    if not learn:
        learn = Learning(standard_id=sub.standard_id,
                         strictness=0.0, corrections_count=0, admin_guidance=[])
        db.add(learn)

    learn.corrections_count = (learn.corrections_count or 0) + 1
    if status == "غير مطابق":
        learn.strictness = min(0.30, (learn.strictness or 0.0) + 0.15)
    elif status == "مطابق":
        learn.strictness = max(0.0, (learn.strictness or 0.0) - 0.05)

    guidance_list = list(learn.admin_guidance or [])
    guidance_list.append({
        "filename": sub.filename,
        "status": status,
        "score": score,
        "evaluation": eval_text or f"حكم معتمد: {status}",
        "at": datetime.utcnow().strftime("%Y-%m-%d %H:%M")
    })
    learn.admin_guidance = guidance_list[-10:]
    learn.updated_at = datetime.utcnow()

    _log(db, admin, "update_evaluation", "submission", sub.id,
         {"before": [old_status, old_score], "after": [status, sub.score],
          "engine_score": sub.engine_score})
    db.commit()
    return {
        "ok": True,
        "submission_id": sub.id,
        "status": sub.final_status,
        "score": sub.score,
        "engine_score": sub.engine_score,
        "reasons": sub.reasons,
        "learn_count": learn.corrections_count,
        "strictness": learn.strictness,
        "guidance_count": len(learn.admin_guidance)
    }


class StdIn(BaseModel):
    code: str
    title: str
    section: str
    evidence: str = ""
    keywords: list[str] = []
    questions: list[str] = []
    approval: bool = False


def _sync_standard_units(db: Session, s: Standard) -> None:
    """ربط المعيار بالجهات المطابقة لقسمه (أو كافة الجهات إن كان «مشترك») دون مسح أي سجل."""
    units = db.query(Unit).filter(Unit.role == "unit").all()
    for u in units:
        should_have = s.section in ("مشترك", u.section)
        has = s in u.standards
        if should_have and not has:
            u.standards.append(s)
        elif not should_have and has:
            has_subs = db.query(Submission).filter_by(unit_id=u.id, standard_id=s.id).count() > 0
            if not has_subs:
                u.standards.remove(s)


@app.get("/api/admin/standards")
def list_standards(token: str, db: Session = Depends(get_db)):
    _admin_guard(token, db)
    return [{"id": s.id, "code": s.code, "title": s.title, "section": s.section,
             "evidence": s.evidence or "", "keywords": s.keywords or [],
             "questions": s.questions or [],
             "approval": bool(s.approval_required),
             "units_count": len(s.units)}
            for s in db.query(Standard).order_by(Standard.code).all()]


@app.post("/api/admin/standards")
def add_standard(body: StdIn, token: str, db: Session = Depends(get_db)):
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403, "شعبة الإيزو فقط تحدد المعايير")
    code = (body.code or "").strip()
    title = (body.title or "").strip()
    section = (body.section or "مشترك").strip()
    if not code or not title:
        raise HTTPException(400, "رمز المعيار وعنوانه مطلوبان")
    if db.query(Standard).filter_by(code=code).first():
        raise HTTPException(400, "رقم المعيار مستخدم مسبقاً")
    s = Standard(code=code, title=title, section=section,
                 evidence=(body.evidence or "").strip(),
                 keywords=[k.strip() for k in (body.keywords or []) if str(k).strip()],
                 questions=[q.strip() for q in (body.questions or []) if str(q).strip()],
                 approval_required=int(body.approval))
    db.add(s)
    db.flush()
    _sync_standard_units(db, s)
    _log(db, admin, "create_standard", "standard", s.id,
         {"code": s.code, "title": s.title, "section": s.section})
    db.commit()
    return {"ok": True, "id": s.id}


@app.put("/api/admin/standard/{sid}")
def update_standard(sid: int, body: StdIn, token: str, db: Session = Depends(get_db)):
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403, "شعبة الإيزو فقط تعدل المعايير")
    s = db.get(Standard, sid)
    if not s:
        raise HTTPException(404, "المعيار غير موجود")
    code = (body.code or "").strip()
    title = (body.title or "").strip()
    section = (body.section or s.section or "مشترك").strip()
    if not code or not title:
        raise HTTPException(400, "رمز المعيار وعنوانه مطلوبان")
    dup = db.query(Standard).filter(Standard.code == code, Standard.id != sid).first()
    if dup:
        raise HTTPException(400, "رقم المعيار مستخدم مسبقاً في بند آخر")
    old_code = s.code
    s.code = code
    s.title = title
    s.section = section
    s.evidence = (body.evidence or "").strip()
    s.keywords = [k.strip() for k in (body.keywords or []) if str(k).strip()]
    if body.questions:
        s.questions = [q.strip() for q in body.questions if str(q).strip()]
    s.approval_required = int(body.approval)
    _sync_standard_units(db, s)
    _log(db, admin, "update_standard", "standard", s.id,
         {"old_code": old_code, "code": s.code, "title": s.title, "section": s.section})
    db.commit()
    return {"ok": True, "id": s.id}


@app.delete("/api/admin/standard/{sid}")
def del_standard(sid: int, token: str, db: Session = Depends(get_db)):
    admin = _current(token, db)
    if admin.role != "admin":
        raise HTTPException(403)
    s = db.get(Standard, sid)
    if not s:
        raise HTTPException(404, "المعيار غير موجود")
    n = db.query(unit_standards).filter_by(standard_id=sid).count()
    sub_n = db.query(Submission).filter_by(standard_id=sid).count()
    if n or sub_n:
        raise HTTPException(400, "لا يمكن حذف البند لارتباطه بجهات أو سجلات تدقيق — "
                                 "أزل الارتباط أولاً ثم أعد المحاولة")
    _log(db, admin, "delete_standard", "standard", sid,
         {"code": s.code, "title": s.title})
    db.delete(s)
    db.commit()
    return {"ok": True}


# ---------------- التقارير الرسمية: HTML + PDF معتمد ----------------
REPORT_CLASSIFICATION = (os.getenv("ISO_REPORT_CLASSIFICATION", "").strip()
                         or "داخلي — للاستخدام الرسمي")
REPORT_PERIOD = (os.getenv("ISO_REPORT_PERIOD", "").strip() or "2025/2026")


def _unit_report_data(db: Session, unit: Unit, token: str,
                      cycle_id: Optional[int] = None) -> dict:
    """تجميع بيانات تقرير جهة واحدة من سجل التدقيق (متكامل مع القرارات والوثائق والتدقيق وCAPA)."""
    default_c = _ensure_default_cycles(db)
    cycle = _resolve_cycle(db, cycle_id)
    latest = _latest_sub_map(db, [unit.id], cycle_id=cycle.id)
    items = []
    for st in sorted(unit.standards, key=lambda s: (s.code or "")):
        sub = latest.get((unit.id, st.id))
        fbs = ([{"from": _admin_name(db, f.admin_id), "message": f.message,
                 "correction": f.correction or None,
                 "at": f.created_at.strftime("%Y-%m-%d %H:%M") if f.created_at else ""}
                for f in sub.feedbacks] if sub else [])
        items.append({
            "code": st.code, "title": st.title, "section": st.section,
            "status": _eff(sub) if sub else "no_evidence",
            "overridden": bool(sub and sub.final_status
                               and sub.final_status != sub.status),
            "score": sub.score if sub else 0.0,
            "engine_score": sub.engine_score if sub else None,
            "filename": sub.filename if sub else None,
            "reasons": sub.reasons if sub else [],
            "feedbacks": fbs,
            "evidence": st.evidence,
            "last_at": sub.created_at.isoformat() if sub else None,
        })
    unit_docs = [
        {"code": d.code, "title": d.title, "doc_type": d.doc_type,
         "version": d.version, "status": d.status, "next_review": d.next_review}
        for d in db.query(ControlledDocument).filter(
            (ControlledDocument.unit_id == unit.id)
            | (ControlledDocument.unit_id.is_(None)
               & ((ControlledDocument.owner == unit.name)
                  | (ControlledDocument.owner == (unit.section or ""))))
        ).order_by(ControlledDocument.id.desc()).all()
    ]
    unit_findings = [
        {"clause": f.clause, "finding_type": f.finding_type,
         "description": f.description, "owner": f.owner,
         "due_date": f.due_date, "status": f.status,
         "capa_ref": f.capa.ref if f.capa else ""}
        for f in db.query(AuditFinding).filter(
            (AuditFinding.unit_id == unit.id)
            | (AuditFinding.unit_id.is_(None)
               & (AuditFinding.unit_name == unit.name))
        ).order_by(AuditFinding.id.desc()).all()
    ]
    today_s = datetime.utcnow().strftime("%Y-%m-%d")
    capa_cyc_filter = (
        (Capa.cycle_id == cycle.id) | Capa.cycle_id.is_(None)
        if cycle.id == default_c.id else (Capa.cycle_id == cycle.id)
    )
    unit_capas = [
        {"ref": c.ref, "source": c.source, "clause": c.clause,
         "nc_type": c.nc_type, "problem": c.problem,
         "root_cause": c.root_cause,
         "corrective_action": c.corrective_action,
         "effectiveness": c.effectiveness,
         "due_date": c.due_date, "status": c.status,
         "overdue": bool(c.due_date and c.due_date < today_s
                         and c.status not in ("مغلق", "مغلقة"))}
        for c in db.query(Capa).filter(
            ((Capa.unit_id == unit.id)
             | (Capa.unit_id.is_(None) & (Capa.unit_name == unit.name))),
            capa_cyc_filter,
        ).order_by(Capa.id.desc()).all()
    ]
    doc_ref = f"ZU/QA/ISO21001-2025/{cycle.code}/REP-{unit.id:03d}"
    cyc_q = f"&cycle_id={cycle.id}" if cycle_id else ""
    return {
        "unit": {"id": unit.id, "name": unit.name, "section": unit.section},
        "cycle": _cycle_dict(cycle),
        "standards": items,
        "docs": unit_docs,
        "findings": unit_findings,
        "capas": unit_capas,
        "doc_ref": doc_ref,
        "generated_at": datetime.now(),
        "audit_period": f"{cycle.name} ({cycle.start_date} — {cycle.end_date})"
                        if cycle.start_date else (cycle.name or REPORT_PERIOD),
        "classification": REPORT_CLASSIFICATION,
        "pdf_url": f"/api/admin/report/{unit.id}/pdf?token={quote(token)}{cyc_q}",
    }


def _institution_report_data(db: Session, token: str,
                             cycle_id: Optional[int] = None) -> dict:
    """تجميع بيانات التقرير المؤسسي المجمّع لكل الجهات (متكامل مع الوثائق والتدقيق وCAPA)."""
    default_c = _ensure_default_cycles(db)
    cycle = _resolve_cycle(db, cycle_id)
    all_units = db.query(Unit).filter_by(role="unit").all()
    latest = _latest_sub_map(db, [u.id for u in all_units], cycle_id=cycle.id)
    units = []
    for unit in all_units:
        statuses, pairs = [], []
        for st in unit.standards:
            sub = latest.get((unit.id, st.id))
            status = _eff(sub) if sub else "no_evidence"
            statuses.append(status)
            pairs.append((status, sub.score if sub else 0.0))
        counts = {"مطابق": 0, "ملاحظات": 0, "غير مطابق": 0,
                  "غير مقروء": 0, "no_evidence": 0}
        for s in statuses:
            counts[s if s in counts else "no_evidence"] += 1
        units.append({
            "id": unit.id, "name": unit.name,
            "section": unit.section or ("كليات" if unit.name.startswith("كلية")
                                        else "إداري ومراكز"),
            "standards_count": len(unit.standards),
            "progress": progress_of(pairs),
            "counts": counts,
        })
    all_docs = db.query(ControlledDocument).all()
    all_audits = db.query(AuditProgram).all()
    all_findings = db.query(AuditFinding).all()
    capa_cyc_filter = (
        (Capa.cycle_id == cycle.id) | Capa.cycle_id.is_(None)
        if cycle.id == default_c.id else (Capa.cycle_id == cycle.id)
    )
    all_capas = db.query(Capa).filter(capa_cyc_filter).order_by(Capa.id.desc()).all()
    today_s = datetime.utcnow().strftime("%Y-%m-%d")
    governance = {
        "docs_total": len(all_docs),
        "docs_approved": sum(1 for d in all_docs if d.status in ("معتمدة", "معتمد")),
        "audits_total": len(all_audits),
        "findings_total": len(all_findings),
        "findings_linked_capa": sum(1 for f in all_findings if f.capa_id),
        "capas_total": len(all_capas),
        "capas_open": sum(1 for c in all_capas if c.status not in ("مغلق", "مغلقة")),
        "capas_closed": sum(1 for c in all_capas if c.status in ("مغلق", "مغلقة")),
        "capas_overdue": sum(1 for c in all_capas
                             if c.due_date and c.due_date < today_s
                             and c.status not in ("مغلق", "مغلقة")),
        "recent_capas": [
            {"ref": c.ref, "unit_name": c.unit_name, "clause": c.clause,
             "nc_type": c.nc_type, "problem": c.problem,
             "effectiveness": c.effectiveness,
             "due_date": c.due_date, "status": c.status,
             "overdue": bool(c.due_date and c.due_date < today_s
                             and c.status not in ("مغلق", "مغلقة"))}
            for c in all_capas[:15]
        ],
    }
    doc_ref = f"ZU/QA/ISO21001-2025/{cycle.code}/REP-INST"
    cyc_q = f"&cycle_id={cycle.id}" if cycle_id else ""
    return {
        "units": units,
        "cycle": _cycle_dict(cycle),
        "governance": governance,
        "doc_ref": doc_ref,
        "generated_at": datetime.now(),
        "audit_period": f"{cycle.name} ({cycle.start_date} — {cycle.end_date})"
                        if cycle.start_date else (cycle.name or REPORT_PERIOD),
        "classification": REPORT_CLASSIFICATION,
        "pdf_url": f"/api/admin/report-institution/pdf?token={quote(token)}{cyc_q}",
    }


def _admin_guard(token: str, db: Session) -> Unit:
    u = _current(token, db)
    if u.role != "admin":
        raise HTTPException(403, "هذه العملية متاحة لشعبة الأيزو فقط")
    return u


@app.get("/api/admin/report/{uid}", response_class=HTMLResponse)
def final_report(uid: int, token: str, cycle_id: Optional[int] = None,
                 db: Session = Depends(get_db)):
    """تقرير جهة واحد — وثيقة رسمية كاملة جاهزة للطباعة والتصدير."""
    _admin_guard(token, db)
    unit = db.get(Unit, uid)
    if not unit or unit.role != "unit":
        raise HTTPException(404, "الجهة غير موجودة")
    data = _unit_report_data(db, unit, token, cycle_id=cycle_id)
    return HTMLResponse(render_unit_report(data))


@app.get("/api/admin/report/{uid}/pdf")
def final_report_pdf(uid: int, token: str, cycle_id: Optional[int] = None,
                     db: Session = Depends(get_db)):
    """نسخة PDF معتمدة: A4، تذييل رسمي، ترقيم صفحات، خطوط مدمجة."""
    _admin_guard(token, db)
    unit = db.get(Unit, uid)
    if not unit or unit.role != "unit":
        raise HTTPException(404, "الجهة غير موجودة")
    unit_name = unit.name
    data = _unit_report_data(db, unit, token, cycle_id=cycle_id)
    html_text = render_unit_report(data)
    doc_ref = data["doc_ref"]
    # تحرير اتصال القاعدة قبل تشغيل المتصفح لتجنب قفل SQLite
    db.close()
    try:
        path = build_pdf(html_text, doc_ref, REPORT_CLASSIFICATION)
    except Exception:
        logger.exception("فشل إنتاج PDF للجهة %s", uid)
        raise HTTPException(
            503, "تعذّر إنتاج ملف PDF حالياً — افتح تقرير HTML واستخدم زر الطباعة")
    safe = unit_name.replace(" ", "-")
    return FileResponse(path, media_type="application/pdf",
                        filename=f"ZU-Audit-Report-{safe}-{time.strftime('%Y%m%d')}.pdf")


@app.get("/api/admin/report-institution", response_class=HTMLResponse)
def institution_report(token: str, cycle_id: Optional[int] = None,
                       db: Session = Depends(get_db)):
    """التقرير المؤسسي المجمّع لكل الكليات والعمادات والمراكز."""
    _admin_guard(token, db)
    return HTMLResponse(render_institution_report(
        _institution_report_data(db, token, cycle_id=cycle_id)))


@app.get("/api/admin/report-institution/pdf")
def institution_report_pdf(token: str, cycle_id: Optional[int] = None,
                           db: Session = Depends(get_db)):
    _admin_guard(token, db)
    data = _institution_report_data(db, token, cycle_id=cycle_id)
    html_text = render_institution_report(data)
    doc_ref = data["doc_ref"]
    db.close()
    try:
        path = build_pdf(html_text, doc_ref, REPORT_CLASSIFICATION)
    except Exception:
        logger.exception("فشل إنتاج PDF للتقرير المؤسسي")
        raise HTTPException(
            503, "تعذّر إنتاج ملف PDF حالياً — افتح تقرير HTML واستخدم زر الطباعة")
    return FileResponse(
        path, media_type="application/pdf",
        filename=f"ZU-Institutional-Audit-Report-{time.strftime('%Y%m%d')}.pdf")


# ---------------- تقارير الجهة (لشاشة الجهة نفسها) ----------------
@app.get("/api/my/report", response_class=HTMLResponse)
def my_unit_report(token: str, cycle_id: Optional[int] = None,
                   db: Session = Depends(get_db)):
    """تقرير المطابقة الرسمي للجهة - متاح للجهة نفسها فقط."""
    u = _current(token, db)
    if u.role != "unit":
        raise HTTPException(403, "هذا التقرير مخصص لشاشة الجهة")
    data = _unit_report_data(db, u, token, cycle_id=cycle_id)
    cyc_q = f"&cycle_id={cycle_id}" if cycle_id else ""
    data["pdf_url"] = f"/api/my/report/pdf?token={quote(token)}{cyc_q}"
    return HTMLResponse(render_unit_report(data))


@app.get("/api/my/report/pdf")
def my_unit_report_pdf(token: str, cycle_id: Optional[int] = None,
                       db: Session = Depends(get_db)):
    """تصدير PDF لتقرير مطابقة الجهة."""
    u = _current(token, db)
    if u.role != "unit":
        raise HTTPException(403, "هذا التقرير مخصص لشاشة الجهة")
    unit_name = u.name
    data = _unit_report_data(db, u, token, cycle_id=cycle_id)
    cyc_q = f"&cycle_id={cycle_id}" if cycle_id else ""
    data["pdf_url"] = f"/api/my/report/pdf?token={quote(token)}{cyc_q}"
    html_text = render_unit_report(data)
    doc_ref = data["doc_ref"]
    db.close()
    try:
        path = build_pdf(html_text, doc_ref, REPORT_CLASSIFICATION)
    except Exception:
        logger.exception("فشل إنتاج PDF لتقرير الجهة %s", u.id)
        raise HTTPException(
            503, "تعذّر إنتاج ملف PDF حالياً — افتح تقرير HTML واستخدم زر الطباعة")
    safe = unit_name.replace(" ", "-")
    return FileResponse(
        path, media_type="application/pdf",
        filename=f"ZU-Compliance-Report-{safe}-{time.strftime('%Y%m%d')}.pdf")


# ---------------- ضبط الوثائق / التدقيق / CAPA (ISO 7.5, 19011, 10.2) ----------------
DOCS_DIR = os.path.join(UPLOAD_DIR, "controlled_docs")
AUDIT_DIR = os.path.join(UPLOAD_DIR, "audit_reports")
os.makedirs(DOCS_DIR, exist_ok=True)
os.makedirs(AUDIT_DIR, exist_ok=True)

DOC_TYPES = ("سياسة", "إجراء", "تعليمة عمل", "نموذج", "سجل", "دليل", "خطة")
DOC_STATUSES = ("مسودة", "قيد المراجعة", "معتمد", "معتمدة", "ملغى")
AUDIT_TYPES = ("داخلي", "خارجي")
AUDIT_STATUSES = ("مخطط", "قيد التنفيذ", "تقرير صادر", "مغلق")
FINDING_TYPES = ("مطابقة", "OFI", "NC بسيطة", "NC رئيسية")
FINDING_STATUSES = ("مفتوح", "قيد المعالجة", "مغلق", "غير قابل للتطبيق")
CAPA_NC_TYPES = ("NC بسيطة", "NC رئيسية", "OFI")
CAPA_STATUSES = ("مفتوح", "تحليل السبب", "خطة تصحيحية",
                 "قيد التنفيذ", "تحقق الفاعلية", "مغلق")
CAPA_STATUS_ALIASES = {
    "تحليل": "تحليل السبب",
    "خطة": "خطة تصحيحية",
    "تنفيذ": "قيد التنفيذ",
    "تحقق فاعلية": "تحقق الفاعلية",
    "مغلقة": "مغلق",
}


def _normalize_capa_status(value: str) -> str:
    v = CAPA_STATUS_ALIASES.get((value or "").strip(), (value or "").strip())
    if v not in CAPA_STATUSES:
        raise HTTPException(
            400, f"حالة CAPA غير صالحة. القيم المسموحة: {', '.join(CAPA_STATUSES)}")
    return v


def _resolve_unit(db: Session, unit_id: Optional[int] = None,
                  unit_name: str = "") -> tuple[Optional[int], str]:
    """يربط السجل بالجهة عبر unit_id مع الاحتفاظ بالاسم كنص عرض."""
    if unit_id:
        u = db.get(Unit, unit_id)
        if u:
            return u.id, u.name
    name = (unit_name or "").strip()
    if name:
        u = db.query(Unit).filter(Unit.name == name).first()
        if u:
            return u.id, u.name
    return None, name


def _resolve_unit_ids_from_scope(db: Session, text_value: str) -> list[int]:
    t = (text_value or "").strip()
    if not t:
        return []
    units = db.query(Unit).filter_by(role="unit").all()
    if t == "جميع الكليات":
        return [u.id for u in units if "كلية" in u.name or u.section == "كليات"]
    if t == "جميع الجهات الإدارية":
        return [u.id for u in units if not ("كلية" in u.name or u.section == "كليات")]
    if t == "جميع الجهات (كليات + إداري)":
        return [u.id for u in units]
    parts = {p.strip() for p in re.split(r"[،,;]", t) if p.strip()}
    return [u.id for u in units if u.name in parts or u.name == t]


def _next_ref(db: Session, model, prefix: str, field: str = "ref") -> str:
    year = datetime.utcnow().year
    like = f"{prefix}-{year}-%"
    col = getattr(model, field)
    rows = db.query(col).filter(col.like(like)).all()
    seq = 0
    for (val,) in rows:
        try:
            seq = max(seq, int(str(val).split("-")[-1]))
        except Exception:
            pass
    return f"{prefix}-{year}-{seq + 1:03d}"


def _doc_dict(d: ControlledDocument) -> dict:
    today_s = datetime.utcnow().strftime("%Y-%m-%d")
    return {
        "id": d.id, "code": d.code or "", "title": d.title,
        "doc_type": d.doc_type or "", "owner": d.owner or "",
        "unit_id": d.unit_id,
        "version": d.version or "1.0", "status": d.status or "معتمد",
        "approved_by": d.approved_by or "", "approved_at": d.approved_at or "",
        "next_review": d.next_review or "",
        "review_due": bool(d.next_review and d.next_review <= today_s
                           and d.status != "ملغى"),
        "notes": d.notes or "",
        "filename": d.filename or "",
        "download_url": f"/api/admin/documents/{d.id}/download" if d.filepath else "",
        "versions": [
            {"id": v.id, "version": v.version, "filename": v.filename,
             "created_at": v.created_at.isoformat() if v.created_at else "",
             "download_url": f"/api/admin/documents/{d.id}/versions/{v.id}/download"}
            for v in sorted(d.versions or [], key=lambda x: x.id, reverse=True)
        ],
        "updated_at": d.updated_at.isoformat() if d.updated_at else "",
    }


def _audit_dict(a: AuditProgram, with_findings=False) -> dict:
    d = {
        "id": a.id, "ref": a.ref or "", "audit_type": a.audit_type or "داخلي",
        "scope": a.scope or "", "standard_ref": a.standard_ref or "ISO 21001:2025",
        "auditee": a.auditee or "",
        "auditee_unit_ids": list(a.auditee_unit_ids or []),
        "auditors": a.auditors or "",
        "planned_date": a.planned_date or "", "status": a.status or "مخطط",
        "summary": a.summary or "", "report_file": a.report_file or "",
        "report_url": f"/api/admin/audits/{a.id}/report" if a.report_path else "",
        "created_at": a.created_at.isoformat() if a.created_at else "",
        "findings_count": len(a.findings or []),
        "nc_count": sum(1 for f in (a.findings or []) if f.finding_type in ("NC بسيطة", "NC رئيسية")),
    }
    if with_findings:
        d["findings"] = [_finding_dict(f) for f in (a.findings or [])]
    return d


def _finding_dict(f: AuditFinding) -> dict:
    return {
        "id": f.id, "audit_id": f.audit_id, "clause": f.clause or "",
        "unit_id": f.unit_id, "unit_name": f.unit_name or "",
        "finding_type": f.finding_type or "OFI",
        "description": f.description or "", "evidence": f.evidence or "",
        "owner": f.owner or "", "due_date": f.due_date or "",
        "status": f.status or "مفتوح", "capa_id": f.capa_id,
        "capa_ref": f.capa.ref if f.capa else "",
        "capa_status": f.capa.status if f.capa else "",
    }


def _capa_dict(c: Capa) -> dict:
    today_s = datetime.utcnow().strftime("%Y-%m-%d")
    return {
        "id": c.id, "ref": c.ref or "", "source": c.source or "",
        "unit_id": c.unit_id, "unit_name": c.unit_name or "",
        "clause": c.clause or "",
        "nc_type": c.nc_type or "NC بسيطة", "problem": c.problem or "",
        "containment": c.containment or "", "root_cause": c.root_cause or "",
        "corrective_action": c.corrective_action or "", "owner": c.owner or "",
        "due_date": c.due_date or "", "status": c.status or "مفتوح",
        "overdue": bool(c.due_date and c.due_date < today_s
                        and c.status not in ("مغلق", "مغلقة")),
        "evidence": c.evidence or "", "effectiveness": c.effectiveness or "",
        "verified_at": c.verified_at or "",
        "closed_at": c.closed_at or "",
        "created_at": c.created_at.isoformat() if c.created_at else "",
        "updated_at": c.updated_at.isoformat() if c.updated_at else "",
    }


# ---- Controlled documents ----
class DocIn(BaseModel):
    code: str = ""
    title: str
    doc_type: str = "إجراء"
    owner: str = ""
    unit_id: Optional[int] = None
    version: str = "1.0"
    status: str = "معتمد"
    approved_by: str = ""
    approved_at: str = ""
    next_review: str = ""
    notes: str = ""


def _validate_doc(body: DocIn) -> None:
    if not (body.title or "").strip():
        raise HTTPException(400, "عنوان الوثيقة مطلوب")
    if body.doc_type not in DOC_TYPES:
        raise HTTPException(400, f"نوع الوثيقة غير صالح. المسموح: {', '.join(DOC_TYPES)}")
    if body.status not in DOC_STATUSES:
        raise HTTPException(400, f"حالة الوثيقة غير صالحة. المسموح: {', '.join(DOC_STATUSES)}")
    if len(body.notes or "") > 4000:
        raise HTTPException(400, "حقل الملاحظات طويل جداً")


@app.get("/api/admin/documents")
def list_documents(token: str, db: Session = Depends(get_db)):
    _admin_guard(token, db)
    docs = db.query(ControlledDocument).order_by(
        ControlledDocument.updated_at.desc(), ControlledDocument.id.desc()).all()
    return [_doc_dict(d) for d in docs]


@app.post("/api/admin/documents")
def create_document(body: DocIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    _validate_doc(body)
    uid, owner_name = _resolve_unit(db, body.unit_id, body.owner)
    data = body.model_dump()
    data["unit_id"] = uid
    data["owner"] = owner_name
    d = ControlledDocument(**data, updated_at=datetime.utcnow())
    db.add(d)
    db.flush()
    _log(db, admin, "create_document", "document", d.id,
         {"code": d.code, "title": d.title, "owner": d.owner})
    db.commit()
    db.refresh(d)
    return {"ok": True, "id": d.id, "document": _doc_dict(d)}


@app.put("/api/admin/documents/{doc_id}")
def update_document(doc_id: int, body: DocIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    _validate_doc(body)
    d = db.get(ControlledDocument, doc_id)
    if not d:
        raise HTTPException(404, "الوثيقة غير موجودة")
    uid, owner_name = _resolve_unit(db, body.unit_id, body.owner)
    data = body.model_dump()
    data["unit_id"] = uid
    data["owner"] = owner_name
    for k, v in data.items():
        setattr(d, k, v)
    d.updated_at = datetime.utcnow()
    _log(db, admin, "update_document", "document", d.id,
         {"code": d.code, "title": d.title, "version": d.version, "status": d.status})
    db.commit()
    return {"ok": True, "document": _doc_dict(d)}


@app.post("/api/admin/documents/{doc_id}/file")
async def upload_document_file(doc_id: int, token: str = Form(...),
                               file: UploadFile = File(...),
                               db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    d = db.get(ControlledDocument, doc_id)
    if not d:
        raise HTTPException(404, "الوثيقة غير موجودة")
    saved = _save_upload(file, DOCS_DIR)
    # أرشفة الإصدار السابق بدلاً من حذفه من القرص
    if d.filepath and os.path.exists(d.filepath):
        db.add(DocumentVersion(
            document_id=d.id,
            version=d.version or "1.0",
            filename=d.filename or "document",
            filepath=d.filepath,
            uploaded_by=admin.id,
        ))
    d.filename = saved["filename"]
    d.filepath = saved["path"]
    d.updated_at = datetime.utcnow()
    _log(db, admin, "upload_document_file", "document", d.id,
         {"file": saved["filename"], "version": d.version})
    db.commit()
    db.refresh(d)
    return {"ok": True, "document": _doc_dict(d)}


@app.get("/api/admin/documents/{doc_id}/download")
def download_document(doc_id: int, token: str, db: Session = Depends(get_db)):
    _admin_guard(token, db)
    d = db.get(ControlledDocument, doc_id)
    if not d or not d.filepath or not os.path.exists(d.filepath):
        raise HTTPException(404, "ملف الوثيقة غير موجود")
    return FileResponse(path=d.filepath, filename=d.filename or "document")


@app.get("/api/admin/documents/{doc_id}/versions/{ver_id}/download")
def download_document_version(doc_id: int, ver_id: int, token: str,
                              db: Session = Depends(get_db)):
    _admin_guard(token, db)
    v = db.get(DocumentVersion, ver_id)
    if not v or v.document_id != doc_id or not v.filepath or not os.path.exists(v.filepath):
        raise HTTPException(404, "نسخة الوثيقة غير موجودة")
    return FileResponse(path=v.filepath, filename=v.filename or "document")


@app.delete("/api/admin/documents/{doc_id}")
def delete_document(doc_id: int, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    d = db.get(ControlledDocument, doc_id)
    if not d:
        raise HTTPException(404, "الوثيقة غير موجودة")
    _log(db, admin, "delete_document", "document", doc_id,
         {"code": d.code, "title": d.title})
    if d.filepath and os.path.exists(d.filepath):
        try:
            os.remove(d.filepath)
        except Exception:
            pass
    for v in list(d.versions or []):
        if v.filepath and os.path.exists(v.filepath):
            try:
                os.remove(v.filepath)
            except Exception:
                pass
    db.delete(d)
    db.commit()
    return {"ok": True}


# ---- Audits ----
class AuditIn(BaseModel):
    ref: str = ""
    audit_type: str = "داخلي"
    scope: str = ""
    standard_ref: str = "ISO 21001:2025"
    auditee: str = ""
    auditors: str = ""
    planned_date: str = ""
    status: str = "مخطط"
    summary: str = ""


class FindingIn(BaseModel):
    clause: str = ""
    unit_id: Optional[int] = None
    unit_name: str = ""
    finding_type: str = "OFI"  # مطابقة/OFI/NC بسيطة/NC رئيسية
    description: str = ""
    evidence: str = ""
    owner: str = ""
    due_date: str = ""
    status: str = "مفتوح"


def _validate_audit(body: AuditIn) -> None:
    if body.audit_type not in AUDIT_TYPES:
        raise HTTPException(400, "نوع التدقيق يجب أن يكون: داخلي أو خارجي")
    if body.status not in AUDIT_STATUSES:
        raise HTTPException(
            400, f"حالة الدورة غير صالحة. المسموح: {', '.join(AUDIT_STATUSES)}")
    if len(body.summary or "") > 8000:
        raise HTTPException(400, "ملخص الدورة طويل جداً")


def _validate_finding(body: FindingIn) -> None:
    if body.finding_type not in FINDING_TYPES:
        raise HTTPException(
            400, f"تصنيف النتيجة غير صالح. المسموح: {', '.join(FINDING_TYPES)}")
    if body.status not in FINDING_STATUSES:
        raise HTTPException(
            400, f"حالة النتيجة غير صالحة. المسموح: {', '.join(FINDING_STATUSES)}")
    if len(body.description or "") > 4000 or len(body.evidence or "") > 4000:
        raise HTTPException(400, "وصف النتيجة أو الدليل طويل جداً")


@app.get("/api/admin/audits")
def list_audits(token: str, db: Session = Depends(get_db)):
    _admin_guard(token, db)
    rows = db.query(AuditProgram).order_by(
        AuditProgram.created_at.desc(), AuditProgram.id.desc()).all()
    return [_audit_dict(a) for a in rows]


@app.post("/api/admin/audits")
def create_audit(body: AuditIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    _validate_audit(body)
    data = body.model_dump()
    prefix = "EA" if data.get("audit_type") == "خارجي" else "IA"
    data["auditee_unit_ids"] = _resolve_unit_ids_from_scope(
        db, data.get("auditee") or data.get("scope") or "")
    for _ in range(3):
        if not body.ref:
            data["ref"] = _next_ref(db, AuditProgram, prefix)
        a = AuditProgram(**data)
        db.add(a)
        try:
            db.flush()
            break
        except IntegrityError:
            db.rollback()
            if body.ref:
                raise HTTPException(400, "مرجع دورة التدقيق مستخدم مسبقاً")
    _log(db, admin, "create_audit", "audit", a.id,
         {"ref": a.ref, "type": a.audit_type, "auditee": a.auditee})
    db.commit()
    db.refresh(a)
    return {"ok": True, "audit": _audit_dict(a, with_findings=True)}


@app.get("/api/admin/audits/{audit_id}")
def get_audit(audit_id: int, token: str, db: Session = Depends(get_db)):
    _admin_guard(token, db)
    a = db.get(AuditProgram, audit_id)
    if not a:
        raise HTTPException(404, "دورة التدقيق غير موجودة")
    return _audit_dict(a, with_findings=True)


@app.put("/api/admin/audits/{audit_id}")
def update_audit(audit_id: int, body: AuditIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    _validate_audit(body)
    a = db.get(AuditProgram, audit_id)
    if not a:
        raise HTTPException(404, "دورة التدقيق غير موجودة")
    for k, v in body.model_dump().items():
        if k == "ref" and not v:
            continue
        setattr(a, k, v)
    a.auditee_unit_ids = _resolve_unit_ids_from_scope(
        db, a.auditee or a.scope or "")
    _log(db, admin, "update_audit", "audit", a.id,
         {"ref": a.ref, "status": a.status})
    db.commit()
    return {"ok": True, "audit": _audit_dict(a, with_findings=True)}


@app.delete("/api/admin/audits/{audit_id}")
def delete_audit(audit_id: int, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    a = db.get(AuditProgram, audit_id)
    if not a:
        raise HTTPException(404, "دورة التدقيق غير موجودة")
    if a.status == "مغلق":
        raise HTTPException(400, "لا يمكن حذف دورة تدقيق مغلقة — أعد فتحها أولاً")
    _log(db, admin, "delete_audit", "audit", audit_id,
         {"ref": a.ref, "findings": len(a.findings or [])})
    if a.report_path and os.path.exists(a.report_path):
        try:
            os.remove(a.report_path)
        except Exception:
            pass
    db.delete(a)
    db.commit()
    return {"ok": True}


@app.post("/api/admin/audits/{audit_id}/findings")
def add_finding(audit_id: int, body: FindingIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    _validate_finding(body)
    a = db.get(AuditProgram, audit_id)
    if not a:
        raise HTTPException(404, "دورة التدقيق غير موجودة")
    if a.status == "مغلق":
        raise HTTPException(400, "دورة التدقيق مغلقة — لا يمكن إضافة نتائج جديدة")
    uid, uname = _resolve_unit(db, body.unit_id, body.unit_name)
    data = body.model_dump()
    data["unit_id"] = uid
    data["unit_name"] = uname
    f = AuditFinding(audit_id=audit_id, **data)
    db.add(f)
    db.flush()
    _log(db, admin, "add_finding", "finding", f.id,
         {"audit_id": audit_id, "type": f.finding_type, "unit": f.unit_name})
    db.commit()
    db.refresh(f)
    return {"ok": True, "finding": _finding_dict(f)}


@app.put("/api/admin/audits/{audit_id}/findings/{finding_id}")
def update_finding(audit_id: int, finding_id: int, body: FindingIn, token: str,
                   db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    _validate_finding(body)
    a = db.get(AuditProgram, audit_id)
    f = db.get(AuditFinding, finding_id)
    if not f or f.audit_id != audit_id:
        raise HTTPException(404, "النتيجة غير موجودة")
    if a and a.status == "مغلق":
        raise HTTPException(400, "دورة التدقيق مغلقة — لا يمكن تعديل النتائج")
    uid, uname = _resolve_unit(db, body.unit_id, body.unit_name)
    data = body.model_dump()
    data["unit_id"] = uid
    data["unit_name"] = uname
    for k, v in data.items():
        setattr(f, k, v)
    _log(db, admin, "update_finding", "finding", f.id,
         {"audit_id": audit_id, "status": f.status, "type": f.finding_type})
    db.commit()
    return {"ok": True, "finding": _finding_dict(f)}


@app.delete("/api/admin/audits/{audit_id}/findings/{finding_id}")
def delete_finding(audit_id: int, finding_id: int, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    a = db.get(AuditProgram, audit_id)
    f = db.get(AuditFinding, finding_id)
    if not f or f.audit_id != audit_id:
        raise HTTPException(404, "النتيجة غير موجودة")
    if a and a.status == "مغلق":
        raise HTTPException(400, "دورة التدقيق مغلقة — لا يمكن حذف النتائج")
    _log(db, admin, "delete_finding", "finding", finding_id,
         {"audit_id": audit_id, "clause": f.clause, "unit": f.unit_name})
    db.delete(f)
    db.commit()
    return {"ok": True}


@app.post("/api/admin/audits/{audit_id}/report")
async def upload_audit_report(audit_id: int, token: str = Form(...),
                              file: UploadFile = File(...),
                              db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    a = db.get(AuditProgram, audit_id)
    if not a:
        raise HTTPException(404, "دورة التدقيق غير موجودة")
    saved = _save_upload(file, AUDIT_DIR)
    if a.report_path and os.path.exists(a.report_path):
        try:
            os.remove(a.report_path)
        except Exception:
            pass
    a.report_file, a.report_path = saved["filename"], saved["path"]
    _log(db, admin, "upload_audit_report", "audit", a.id,
         {"file": saved["filename"]})
    db.commit()
    return {"ok": True, "audit": _audit_dict(a, with_findings=True)}


@app.get("/api/admin/audits/{audit_id}/report")
def download_audit_report(audit_id: int, token: str, db: Session = Depends(get_db)):
    _admin_guard(token, db)
    a = db.get(AuditProgram, audit_id)
    if not a or not a.report_path or not os.path.exists(a.report_path):
        raise HTTPException(404, "تقرير التدقيق غير موجود")
    return FileResponse(path=a.report_path, filename=a.report_file or "audit-report")


# ---- CAPA ----
class CapaIn(BaseModel):
    source: str = "تدقيق داخلي"
    unit_id: Optional[int] = None
    unit_name: str = ""
    clause: str = ""
    nc_type: str = "NC بسيطة"
    problem: str = ""
    containment: str = ""
    root_cause: str = ""
    corrective_action: str = ""
    owner: str = ""
    due_date: str = ""
    status: str = "مفتوح"
    evidence: str = ""
    effectiveness: str = ""


class UnitCapaUpdateIn(BaseModel):
    containment: str = ""
    root_cause: str = ""
    corrective_action: str = ""
    evidence: str = ""
    owner: str = ""
    status: str = ""


def _validate_and_prepare_capa(db: Session, body: CapaIn) -> dict:
    if body.nc_type not in CAPA_NC_TYPES:
        raise HTTPException(
            400, f"تصنيف عدم المطابقة غير صالح. المسموح: {', '.join(CAPA_NC_TYPES)}")
    status = _normalize_capa_status(body.status)
    for field_name in ("problem", "containment", "root_cause",
                       "corrective_action", "evidence", "effectiveness"):
        if len(getattr(body, field_name) or "") > 4000:
            raise HTTPException(400, f"الحقل {field_name} يتجاوز الحد المسموح (4000 حرف)")
    if status == "مغلق":
        missing = []
        if not (body.root_cause or "").strip():
            missing.append("السبب الجذري")
        if not (body.corrective_action or "").strip():
            missing.append("الإجراء التصحيحي")
        if not (body.evidence or "").strip():
            missing.append("دليل التنفيذ")
        if not (body.effectiveness or "").strip():
            missing.append("تحقق الفاعلية")
        if missing:
            raise HTTPException(
                400, "لا يمكن إغلاق CAPA قبل استيفاء: " + "، ".join(missing))
    uid, uname = _resolve_unit(db, body.unit_id, body.unit_name)
    data = body.model_dump()
    data["status"] = status
    data["unit_id"] = uid
    data["unit_name"] = uname
    return data


@app.get("/api/admin/capas")
def list_capas(token: str, db: Session = Depends(get_db)):
    _admin_guard(token, db)
    rows = db.query(Capa).order_by(Capa.updated_at.desc(), Capa.id.desc()).all()
    return [_capa_dict(c) for c in rows]


@app.post("/api/admin/capas")
def create_capa(body: CapaIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    data = _validate_and_prepare_capa(db, body)
    if data["status"] == "مغلق":
        data["closed_at"] = datetime.utcnow().strftime("%Y-%m-%d")
        data["closed_by"] = admin.id
        data["verified_by"] = admin.id
        data["verified_at"] = data["closed_at"]
    for _ in range(3):
        c = Capa(ref=_next_ref(db, Capa, "CAPA"), **data,
                 updated_at=datetime.utcnow())
        db.add(c)
        try:
            db.flush()
            break
        except IntegrityError:
            db.rollback()
    _log(db, admin, "create_capa", "capa", c.id,
         {"ref": c.ref, "unit": c.unit_name, "nc_type": c.nc_type, "status": c.status})
    db.commit()
    db.refresh(c)
    return {"ok": True, "capa": _capa_dict(c)}


@app.put("/api/admin/capas/{capa_id}")
def update_capa(capa_id: int, body: CapaIn, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    c = db.get(Capa, capa_id)
    if not c:
        raise HTTPException(404, "سجل CAPA غير موجود")
    data = _validate_and_prepare_capa(db, body)
    prev_status = c.status
    for k, v in data.items():
        setattr(c, k, v)
    c.updated_at = datetime.utcnow()
    if c.status == "مغلق":
        if not c.closed_at:
            c.closed_at = datetime.utcnow().strftime("%Y-%m-%d")
        c.closed_by = admin.id
        c.verified_by = admin.id
        if not c.verified_at:
            c.verified_at = c.closed_at
    else:
        c.closed_at = ""
        c.closed_by = None
    # مزامنة حالة نتيجة التدقيق المرتبطة مع حالة CAPA
    db.query(AuditFinding).filter(AuditFinding.capa_id == c.id).update(
        {AuditFinding.status: "مغلق" if c.status == "مغلق" else "مفتوح"},
        synchronize_session=False)
    _log(db, admin, "update_capa", "capa", c.id,
         {"ref": c.ref, "status": [prev_status, c.status]})
    db.commit()
    return {"ok": True, "capa": _capa_dict(c)}


@app.post("/api/admin/findings/{finding_id}/create-capa")
def create_capa_from_finding(finding_id: int, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    f = db.get(AuditFinding, finding_id)
    if not f:
        raise HTTPException(404, "النتيجة غير موجودة")
    if f.capa_id and db.get(Capa, f.capa_id):
        return {"ok": True, "capa": _capa_dict(db.get(Capa, f.capa_id)), "existing": True}
    a = db.get(AuditProgram, f.audit_id)
    src = "تدقيق خارجي" if (a and a.audit_type == "خارجي") else "تدقيق داخلي"
    nc_type = f.finding_type if f.finding_type in CAPA_NC_TYPES else "NC بسيطة"
    uid, uname = _resolve_unit(db, f.unit_id, f.unit_name or (a.auditee if a else ""))
    for _ in range(3):
        c = Capa(ref=_next_ref(db, Capa, "CAPA"), source=src,
                 unit_id=uid, unit_name=uname,
                 clause=f.clause or "", nc_type=nc_type,
                 problem=f.description or "", owner=f.owner or uname,
                 due_date=f.due_date or "", status="مفتوح",
                 updated_at=datetime.utcnow())
        db.add(c)
        try:
            db.flush()
            break
        except IntegrityError:
            db.rollback()
    f.capa_id = c.id
    _log(db, admin, "create_capa_from_finding", "capa", c.id,
         {"ref": c.ref, "finding_id": finding_id, "unit": uname})
    db.commit()
    db.refresh(c)
    return {"ok": True, "capa": _capa_dict(c), "existing": False}


@app.delete("/api/admin/capas/{capa_id}")
def delete_capa(capa_id: int, token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    c = db.get(Capa, capa_id)
    if not c:
        raise HTTPException(404, "سجل CAPA غير موجود")
    _log(db, admin, "delete_capa", "capa", capa_id,
         {"ref": c.ref, "unit": c.unit_name, "status": c.status})
    db.query(AuditFinding).filter(AuditFinding.capa_id == capa_id).update(
        {AuditFinding.capa_id: None})
    db.delete(c)
    db.commit()
    return {"ok": True}


# ---- مسارات الجهة لمعالجة CAPA المسندة إليها (ISO 10.2) ----
@app.get("/api/my/capas")
def my_capas(token: str, db: Session = Depends(get_db)):
    u = _current(token, db)
    rows = db.query(Capa).filter(
        (Capa.unit_id == u.id)
        | (Capa.unit_id.is_(None) & (Capa.unit_name == u.name))
    ).order_by(Capa.updated_at.desc(), Capa.id.desc()).all()
    return [_capa_dict(c) for c in rows]


@app.put("/api/my/capas/{capa_id}")
def update_my_capa(capa_id: int, body: UnitCapaUpdateIn, token: str,
                   db: Session = Depends(get_db)):
    """الجهة تُدخل الاحتواء والسبب الجذري والإجراء والدليل وتطلب تحقق الفاعلية.
    الإغلاق النهائي وتحقق الفاعلية يبقيان لشعبة الأيزو حصراً.
    """
    u = _current(token, db)
    c = db.get(Capa, capa_id)
    if not c:
        raise HTTPException(404, "سجل CAPA غير موجود")
    belongs = (c.unit_id == u.id) or (c.unit_id is None and c.unit_name == u.name)
    if u.role != "admin" and not belongs:
        raise HTTPException(403, "غير مصرح بتعديل سجل CAPA لجهة أخرى")
    if c.status == "مغلق":
        raise HTTPException(400, "سجل CAPA مغلق ولا يمكن تعديله من واجهة الجهة")
    for field_name in ("containment", "root_cause", "corrective_action", "evidence"):
        val = getattr(body, field_name) or ""
        if len(val) > 4000:
            raise HTTPException(400, "النص المدخل يتجاوز الحد المسموح (4000 حرف)")
        setattr(c, field_name, val.strip())
    if body.owner:
        c.owner = body.owner.strip()[:200]
    if body.status:
        st = _normalize_capa_status(body.status)
        if st == "مغلق":
            raise HTTPException(
                403, "إغلاق CAPA يتم بعد تحقق الفاعلية من شعبة الأيزو فقط")
        if st == "تحقق الفاعلية" and (not c.root_cause or not c.corrective_action or not c.evidence):
            raise HTTPException(
                400, "لطلب تحقق الفاعلية يجب تعبئة السبب الجذري والإجراء التصحيحي ودليل التنفيذ")
        c.status = st
    elif c.root_cause and c.corrective_action and c.evidence:
        c.status = "تحقق الفاعلية"
    elif c.root_cause and c.corrective_action:
        c.status = "قيد التنفيذ"
    elif c.root_cause:
        c.status = "خطة تصحيحية"
    if c.unit_id is None:
        c.unit_id = u.id
    c.updated_at = datetime.utcnow()
    _log(db, u, "unit_update_capa", "capa", c.id,
         {"ref": c.ref, "status": c.status})
    db.commit()
    return {"ok": True, "capa": _capa_dict(c)}


# ---------------- سجل التدقيق الإداري والنسخ الاحتياطي ----------------
@app.get("/api/admin/audit-log")
def list_audit_log(token: str, limit: int = 120, entity: str = "",
                   action: str = "", q: str = "",
                   db: Session = Depends(get_db)):
    _admin_guard(token, db)
    lim = max(1, min(500, int(limit)))
    query = db.query(AuditLog)
    if entity:
        query = query.filter(AuditLog.entity == entity.strip())
    if action:
        query = query.filter(AuditLog.action == action.strip())
    if q:
        like = f"%{q.strip()}%"
        query = query.filter(
            AuditLog.actor_name.like(like)
            | AuditLog.detail.like(like)
            | AuditLog.entity_id.like(like))
    rows = query.order_by(AuditLog.id.desc()).limit(lim).all()
    return [
        {"id": r.id,
         "at": r.at.strftime("%Y-%m-%d %H:%M:%S") if r.at else "",
         "actor_id": r.actor_id,
         "actor_name": r.actor_name or "النظام",
         "action": r.action,
         "entity": r.entity,
         "entity_id": r.entity_id,
         "detail": r.detail,
         "ip": r.ip}
        for r in rows
    ]


@app.get("/api/admin/backups")
def list_backups(token: str, db: Session = Depends(get_db)):
    _admin_guard(token, db)
    from database import BACKUP_DIR
    os.makedirs(BACKUP_DIR, exist_ok=True)
    items = []
    for fname in sorted(os.listdir(BACKUP_DIR), reverse=True):
        if fname.startswith("iso-") and fname.endswith(".db"):
            fpath = os.path.join(BACKUP_DIR, fname)
            try:
                st = os.stat(fpath)
                items.append({
                    "name": fname,
                    "size_kb": round(st.st_size / 1024, 1),
                    "created_at": datetime.fromtimestamp(
                        st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
                })
            except OSError:
                pass
    return items


@app.post("/api/admin/backup")
def create_backup(token: str, db: Session = Depends(get_db)):
    admin = _admin_guard(token, db)
    path = backup_db("manual")
    if not path:
        raise HTTPException(500, "تعذّر إنشاء نسخة احتياطية")
    _log(db, admin, "create_backup", "database", os.path.basename(path))
    db.commit()
    return {"ok": True, "name": os.path.basename(path)}


# ---------------- دليل التدقيق + الواجهة ----------------
if os.path.isdir(STATIC_DIR):
    app.mount("/", StaticFiles(html=True, directory=STATIC_DIR), name="static")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8100)
