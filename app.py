"""نقطة دخول Vercel — إعداد FastAPI preset.

Vercel يوجّه كل الطلبات إلى تطبيق FastAPI كما هو محليًا (بلا rewrites)،
لذا تصل المسارات إلى التطبيق دون تغيير، ويعمل /api/login وغيره مباشرة.
نظام ملفات Vercel للقراءة فقط عدا /tmp، فتُخزَّن قاعدة البيانات والرفوعات
هناك وتُعاد تهيئتها تلقائيًا عند أول إقلاع بارد.
للإنتاج الفعلي يلزم خادم بقرص دائم (Render/Railway) أو قاعدة بيانات خارجية.
"""
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.join(ROOT, "backend")
if BACKEND not in sys.path:
    sys.path.insert(0, BACKEND)

# Vercel: قرص مؤقت فقط (/tmp)، ويُعاد إنشاؤه عند كل إقلاع بارد.
DATA_DIR = os.environ.setdefault("DATA_DIR", "/tmp/zu-iso-data")
os.makedirs(DATA_DIR, exist_ok=True)

# حد جسم الطلب في Vercel هو 4.5MB
os.environ.setdefault("ISO_MAX_UPLOAD_MB", "4")
os.environ.setdefault("ISO_MAX_REQUEST_MB", "4")

if not os.path.exists(os.path.join(DATA_DIR, "iso.db")):
    from seed import seed

    seed()

from main import app  # noqa: E402


@app.middleware("http")
async def _strip_function_prefix(request, call_next):
    """توافق خلفي: إزالة بادئة /api/index إن وصلت من إعداد توجيه قديم."""
    path = request.scope.get("path", "")
    if path.startswith("/api/index"):
        request.scope["path"] = path[len("/api/index"):] or "/"
    return await call_next(request)
