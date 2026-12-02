"""قاعدة البيانات — SQLite مع إعدادات أمان ومتانة إنتاجية.

- مفتاح توقيع عشوائي يُحفظ في ملف بصلاحيات مقيدة (لا مفتاح افتراضي معلن).
- تفعيل المفاتيح الأجنبية وWAL وbusy_timeout على كل اتصال.
- نسخ احتياطي متسق عبر واجهة sqlite3 backup (لا نسخ ملف ساخن).
"""
import os
import secrets
import sqlite3
from datetime import datetime

from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker, declarative_base

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.getenv("DATA_DIR", "").strip() or BASE_DIR
os.makedirs(DATA_DIR, exist_ok=True)
DB_PATH = os.path.join(DATA_DIR, "iso.db")
BACKUP_DIR = os.path.join(DATA_DIR, "backups")
SECRET_FILE = os.path.join(DATA_DIR, ".secret_key")


def _load_secret() -> bytes:
    """مفتاح التوقيع: من البيئة، أو ملف محلي بصلاحيات 0600، أو توليد جديد."""
    env = os.getenv("ISO_SECRET_KEY", "").strip()
    if env:
        return env.encode("utf-8")
    try:
        if os.path.exists(SECRET_FILE):
            with open(SECRET_FILE, "r", encoding="utf-8") as fh:
                value = fh.read().strip()
            if len(value) >= 32:
                return value.encode("utf-8")
    except OSError:
        pass
    value = secrets.token_urlsafe(48)
    try:
        fd = os.open(SECRET_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(value)
    except OSError:
        pass
    return value.encode("utf-8")


SECRET = _load_secret()

engine = create_engine(
    f"sqlite:///{DB_PATH}",
    connect_args={"check_same_thread": False, "timeout": 30},
    pool_pre_ping=True,
)


@event.listens_for(engine, "connect")
def _sqlite_pragmas(dbapi_connection, connection_record):  # noqa: ANN001
    """إعدادات تُطبَّق على كل اتصال جديد."""
    cur = dbapi_connection.cursor()
    try:
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA busy_timeout=10000")
    finally:
        cur.close()


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def backup_db(tag: str = "auto") -> str | None:
    """نسخة احتياطية متسقة من قاعدة البيانات، مع الاحتفاظ بآخر 14 نسخة."""
    if not os.path.exists(DB_PATH):
        return None
    os.makedirs(BACKUP_DIR, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = os.path.join(BACKUP_DIR, f"iso-{stamp}-{tag}.db")
    try:
        src = sqlite3.connect(DB_PATH)
        dst = sqlite3.connect(target)
        try:
            with dst:
                src.backup(dst)
        finally:
            src.close()
            dst.close()
    except Exception:
        try:
            if os.path.exists(target):
                os.remove(target)
        except OSError:
            pass
        raise
    try:
        files = sorted(
            (os.path.join(BACKUP_DIR, f) for f in os.listdir(BACKUP_DIR)
             if f.startswith("iso-") and f.endswith(".db")),
            key=os.path.getmtime,
        )
        for old in files[:-14]:
            os.remove(old)
    except OSError:
        pass
    return target
