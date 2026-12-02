"""تصدير التقارير إلى PDF معتمد — A4، ترويسة/تذييل وترقيم صفحات.

المسار: HTML جاهز ← Microsoft Edge/Google Chrome بلا واجهة (print-to-pdf)
← دمج تذييل رسمي وترقيم صفحات بـ reportlab/pypdf ← ملف PDF نهائي.

لا يعتمد على أي خدمة خارجية أو مكتبة رسومية ثقيلة، ويعمل دون اتصال بالإنترنت.
"""
from __future__ import annotations

import hashlib
import io
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid

from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

try:  # تشكيل الحروف العربية للطباعة على القماش (canvas)
    import arabic_reshaper
    from bidi.algorithm import get_display
except Exception:  # pragma: no cover - بيئة بلا حزم التشكيل
    arabic_reshaper = None
    get_display = None

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.getenv("DATA_DIR", "").strip() or BASE_DIR
CACHE_DIR = os.path.join(DATA_DIR, "reports")
TMP_DIR = os.path.join(CACHE_DIR, "tmp")
MAX_CACHED_PDFS = int(os.getenv("ISO_MAX_CACHED_PDFS", "40"))

BROWSER_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
]

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\tahoma.ttf",
    r"C:\Windows\Fonts\segoeui.ttf",
    r"C:\Windows\Fonts\arial.ttf",
    "/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]

_FONT_NAME = "ZUFooter"
_font_ready = False


def find_browser() -> str | None:
    override = os.environ.get("ZU_BROWSER")
    if override and os.path.exists(override):
        return override
    for path in BROWSER_CANDIDATES:
        if path and os.path.exists(path):
            return path
    return None


def pdf_supported() -> bool:
    return find_browser() is not None


def _register_font() -> str | None:
    global _font_ready
    if _font_ready:
        return _FONT_NAME
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            try:
                pdfmetrics.registerFont(TTFont(_FONT_NAME, path))
                _font_ready = True
                return _FONT_NAME
            except Exception:
                continue
    return None


def _shape(text: str) -> str:
    """تحويل العربية إلى ترتيب بصري مقبول في reportlab."""
    if get_display is None or arabic_reshaper is None:
        return text
    try:
        return get_display(arabic_reshaper.reshape(text))
    except Exception:
        return text


def _ensure_dirs() -> None:
    os.makedirs(CACHE_DIR, exist_ok=True)
    os.makedirs(TMP_DIR, exist_ok=True)


def cleanup_cache() -> dict:
    """تنظيف مجلد tmp وتقليم ملفات PDF القديمة لمنع تضخّم القرص."""
    _ensure_dirs()
    removed_tmp = 0
    for name in os.listdir(TMP_DIR):
        p = os.path.join(TMP_DIR, name)
        try:
            if os.path.isdir(p):
                shutil.rmtree(p, ignore_errors=True)
            else:
                os.remove(p)
            removed_tmp += 1
        except OSError:
            pass

    pdfs = []
    for name in os.listdir(CACHE_DIR):
        p = os.path.join(CACHE_DIR, name)
        if os.path.isfile(p) and (name.endswith(".pdf") or name.endswith(".part")):
            if name.endswith(".part"):
                try:
                    os.remove(p)
                except OSError:
                    pass
            else:
                pdfs.append(p)
    pdfs.sort(key=lambda x: os.path.getmtime(x))
    removed_pdfs = 0
    for old in pdfs[:-MAX_CACHED_PDFS]:
        try:
            os.remove(old)
            removed_pdfs += 1
        except OSError:
            pass
    return {"removed_tmp": removed_tmp, "removed_pdfs": removed_pdfs}


def _cache_fingerprint(html_text: str) -> str:
    """تطبيع HTML قبل حساب مفتاح الكاش (إزالة الرموز والطوابع الزمنية المتغيرة)."""
    cleaned = re.sub(r"[?&](token|ticket|_v|_t)=[^\"'&\s>]+", "", html_text)
    return cleaned


def _print_to_pdf(html_path: str, pdf_path: str, browser: str) -> bool:
    profile = tempfile.mkdtemp(prefix="zuprof_", dir=TMP_DIR)
    file_url = "file:///" + html_path.replace("\\", "/").lstrip("/")
    args = [
        browser,
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-sync",
        "--disable-background-networking",
        "--disable-component-update",
        "--no-pdf-header-footer",
        "--virtual-time-budget=8000",
        f"--user-data-dir={profile}",
        f"--print-to-pdf={pdf_path}",
    ]
    if os.name != "nt":
        args.extend(["--no-sandbox", "--disable-dev-shm-usage"])
    args.append(file_url)
    flags = 0
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        subprocess.run(args, check=False, timeout=120, creationflags=flags,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        last_size = -1
        for _ in range(40):
            if os.path.exists(pdf_path):
                size = os.path.getsize(pdf_path)
                if size > 1024 and size == last_size:
                    return True
                last_size = size
            time.sleep(0.25)
        return os.path.exists(pdf_path) and os.path.getsize(pdf_path) > 1024
    except Exception:
        return False
    finally:
        for _ in range(5):
            shutil.rmtree(profile, ignore_errors=True)
            if not os.path.exists(profile):
                break
            time.sleep(0.2)


def _stamp_footer(source: str, target: str, doc_ref: str,
                  classification: str) -> None:
    reader = PdfReader(source)
    total = len(reader.pages)
    font = _register_font()
    writer = PdfWriter()

    width, _ = A4
    for index, page in enumerate(reader.pages, start=1):
        if index > 1:  # الغلاف بلا تذييل
            buf = io.BytesIO()
            c = canvas.Canvas(buf, pagesize=A4)
            c.setStrokeColorRGB(0.77, 0.61, 0.15)
            c.setLineWidth(0.7)
            c.line(38, 40, width - 38, 40)
            c.setStrokeColorRGB(0.86, 0.89, 0.93)
            c.setLineWidth(0.4)
            c.line(38, 38.2, width - 38, 38.2)
            c.setFillColorRGB(0.36, 0.43, 0.53)
            if font:
                c.setFont(font, 7.2)
                left = _shape(f"صفحة {index} من {total}")
                right = _shape(f"{doc_ref}  |  {classification}")
            else:
                c.setFont("Helvetica", 7.2)
                left = f"Page {index} / {total}"
                right = f"{doc_ref} | Internal - Official Use"
            c.drawString(38, 27, left)
            c.drawRightString(width - 38, 27, right)
            c.save()
            buf.seek(0)
            overlay = PdfReader(buf).pages[0]
            page.merge_page(overlay)
        writer.add_page(page)

    writer.add_metadata({
        "/Title": doc_ref,
        "/Author": "جامعة الزرقاء — عمادة التطوير وضمان الجودة",
        "/Subject": "تقرير تدقيق داخلي — ISO 21001:2025",
        "/Creator": "نظام التدقيق الداخلي الإلكتروني",
    })
    with open(target, "wb") as fh:
        writer.write(fh)


def build_pdf(html_text: str, doc_ref: str,
              classification: str = "داخلي — للاستخدام الرسمي") -> str:
    """يبني (أو يعيد من الذاكرة) ملف PDF للوثيقة ويرجع مساره."""
    _ensure_dirs()
    norm_html = _cache_fingerprint(html_text)
    key = hashlib.sha1((doc_ref + "\x00" + classification + "\x00"
                        + norm_html).encode("utf-8")).hexdigest()[:20]
    final_path = os.path.join(CACHE_DIR, f"{key}.pdf")
    if os.path.exists(final_path) and os.path.getsize(final_path) > 1024:
        return final_path

    browser = find_browser()
    if not browser:
        raise RuntimeError("لم يُعثر على متصفح (Edge/Chrome) لإنتاج ملف PDF")

    token = uuid.uuid4().hex[:10]
    html_path = os.path.join(TMP_DIR, f"r_{token}.html")
    raw_path = os.path.join(TMP_DIR, f"r_{token}.raw.pdf")
    try:
        with open(html_path, "w", encoding="utf-8") as fh:
            fh.write(norm_html)
        if not _print_to_pdf(html_path, raw_path, browser):
            raise RuntimeError("تعذّر إنتاج ملف PDF من المتصفح")
        part_path = final_path + ".part"
        _stamp_footer(raw_path, part_path, doc_ref, classification)
        os.replace(part_path, final_path)
        cleanup_cache()
        return final_path
    finally:
        for path in (html_path, raw_path):
            try:
                os.remove(path)
            except OSError:
                pass


def page_count(path: str) -> int:
    try:
        return len(PdfReader(path).pages)
    except Exception:
        return 0
