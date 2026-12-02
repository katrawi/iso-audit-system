"""محرك التقارير الرسمية — جامعة الزرقاء | ISO 21001:2025.

ينتج وثيقة تدقيق احترافية جاهزة للطباعة/التصدير PDF بصيغة A4:
غلاف رسمي، ضبط وثائقي، ملخص تنفيذي، منهجية، نتائج ورسوم بيانية،
سجل تفصيلي، عدم مطابقات وإجراءات تصحيحية (CAR)، خلاصة، توقيعات، ملاحق.

الوحدة مستقلة عن قاعدة البيانات وقاعدة الخادم: تستقبل قاموس بيانات
وترجع HTML كامل، ما يجعلها قابلة للاختبار وإعادة الاستخدام.
"""
from __future__ import annotations

import base64
import html
import os
import re
from datetime import datetime, timedelta

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FONT_DIR = os.path.join(BASE_DIR, "static", "fonts")

# --------------------------------------------------------------------------
# ثوابت الهوية والأوزان
# --------------------------------------------------------------------------
NAVY = "#0b192c"
GOLD = "#c59b27"

INST_AR = ("المملكة الأردنية الهاشمية", "جامعة الزرقاء",
           "عمادة التطوير وضمان الجودة", "شعبة الأيزو والاعتماد الأكاديمي")
STANDARD_NAME = "ISO 21001:2025"
SYSTEM_NAME = "نظام التدقيق الداخلي الإلكتروني"

from audit_engine import STATUS_POINTS

STATUS_META = {
    "مطابق": ("مطابق", "ok", "#059669"),
    "ملاحظات": ("ملاحظات", "warn", "#d97706"),
    "غير مطابق": ("غير مطابق", "bad", "#dc2626"),
    "غير مقروء": ("غير مقروء", "neutral", "#475569"),
    "no_evidence": ("لم يُرفع دليل", "none", "#94a3b8"),
}
STATUS_ORDER = ["مطابق", "ملاحظات", "غير مطابق", "غير مقروء", "no_evidence"]

LEVELS = [(90, "امتثال متقدّم"), (75, "امتثال جيد جداً"), (60, "امتثال جيد"),
          (40, "امتثال جزئي"), (0, "امتثال ضعيف")]

READY_PCT = 85

_EMOJI = re.compile(
    "[\U0001F000-\U0001FAFF\u2190-\u21FF\u2300-\u27BF\u2B00-\u2BFF"
    "\uFE0F\u200D\u2705\u274C\u26A0\u2696\u26A1]"
)


# --------------------------------------------------------------------------
# أدوات مساعدة
# --------------------------------------------------------------------------
def e(value) -> str:
    """تهريب آمن للنصوص العربية داخل HTML."""
    return html.escape(str(value if value is not None else ""), quote=True)


def pct_of(pairs) -> float:
    if not pairs:
        return 0.0
    return round(100 * sum(STATUS_POINTS.get(s, 0.0) for s, _ in pairs) / len(pairs), 1)


def level_of(pct: float) -> str:
    for boundary, label in LEVELS:
        if pct >= boundary:
            return label
    return LEVELS[-1][1]


def tone_of(pct: float) -> str:
    if pct >= 75:
        return "ok"
    if pct >= 50:
        return "warn"
    return "bad"


def counts_of(statuses) -> dict:
    out = {k: 0 for k in STATUS_ORDER}
    for s in statuses:
        out[s if s in out else "no_evidence"] += 1
    return out


def clean_reason(text, limit: int = 0) -> str:
    """تهذيب حيثيات المحرك لعرضها في الوثيقة الرسمية (بلا رموز تعبيرية)."""
    s = _EMOJI.sub("", str(text or ""))
    s = re.sub(r"\s+", " ", s.replace("|", "؛")).strip(" •-؛")
    for prefix in ("الحكم:", "التقييم:", "حكم المدقق:", "ملاحظة التدقيق:"):
        if s.startswith(prefix):
            s = s[len(prefix):].strip()
    if limit and len(s) > limit:
        s = s[:limit].rsplit(" ", 1)[0].rstrip("،؛.") + "…"
    return s


REASON_PRIORITY = ("حكم التدقيق", "حالات عدم المطابقة", "قصور في",
                   "الإجراء التصحيحي", "الأدلة الموضوعية", "ملاحظة المدقق")


def pick_reasons(reasons, limit: int = 3, width: int = 150):
    """أهم حيثيات التقييم بترتيب منطقي: الحكم، ثم الفجوات، ثم الإجراء التصحيحي."""
    items = [clean_reason(r) for r in (reasons or [])]
    items = [i for i in items if i]
    ordered = []
    for label in REASON_PRIORITY:
        for item in items:
            if item.startswith(label) and item not in ordered:
                ordered.append(item)
    for item in items:
        if item not in ordered:
            ordered.append(item)
    return [clean_reason(i, width) for i in ordered[:limit]]


def fmt_date(value, fmt="%Y-%m-%d") -> str:
    if isinstance(value, datetime):
        return value.strftime(fmt)
    if isinstance(value, str) and value:
        return value[:10]
    return "—"


def arabic_date(value) -> str:
    if isinstance(value, str) and value:
        value = datetime.fromisoformat(value[:19])
    if not isinstance(value, datetime):
        return "—"
    months = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران",
              "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"]
    return f"{value.day} {months[value.month - 1]} {value.year}"


# --------------------------------------------------------------------------
# الخطوط — تُدمج داخل الوثيقة (base64) لضمان ثبات الشكل وطباعة بلا إنترنت
# --------------------------------------------------------------------------
def _font_data_uri(name: str) -> str:
    path = os.path.join(FONT_DIR, name)
    if not os.path.exists(path):
        return ""
    with open(path, "rb") as fh:
        return "data:font/woff2;base64," + base64.b64encode(fh.read()).decode()


_FONT_CSS_CACHE = None


def font_css() -> str:
    global _FONT_CSS_CACHE
    if _FONT_CSS_CACHE is None:
        arabic = _font_data_uri("cairo-arabic-wght-normal.woff2")
        latin = _font_data_uri("cairo-latin-wght-normal.woff2")
        blocks = []
        if arabic:
            blocks.append(
                "@font-face{font-family:'ZU Cairo';font-style:normal;"
                "font-weight:200 900;font-display:swap;"
                f"src:url({arabic}) format('woff2');"
                "unicode-range:U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,"
                "U+0898-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,"
                "U+FB50-FDFF,U+FE70-FEFF;}")
        if latin:
            blocks.append(
                "@font-face{font-family:'ZU Cairo';font-style:normal;"
                "font-weight:200 900;font-display:swap;"
                f"src:url({latin}) format('woff2');"
                "unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,"
                "U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,"
                "U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;}")
        _FONT_CSS_CACHE = "".join(blocks)
    return _FONT_CSS_CACHE


# --------------------------------------------------------------------------
# ورقة الأنماط (لا تُمرّر على f-string لتجنب تعارض الأقواس)
# --------------------------------------------------------------------------
STYLE = """
:root{
  --navy:#0b192c; --navy-2:#122c4b; --gold:#c59b27; --gold-soft:#f7efd8;
  --ink:#111c2e; --body:#1f2937; --muted:#5b6b80; --line:#d5dde8;
  --line-soft:#e8eef6; --wash:#f6f8fb; --card:#ffffff;
  --ok:#047857; --ok-bg:#ecfdf5; --ok-line:#a7f3d0;
  --warn:#b45309; --warn-bg:#fffbeb; --warn-line:#fcd34d;
  --bad:#b91c1c; --bad-bg:#fef2f2; --bad-line:#fca5a5;
}
*{box-sizing:border-box;}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact;}
body{
  margin:0;background:#eef2f7;color:var(--body);
  font-family:'ZU Cairo','Segoe UI',Tahoma,Arial,sans-serif;
  font-size:10.5pt;line-height:1.75;
  font-variant-numeric:tabular-nums;
}
.doc{
  width:210mm;min-height:297mm;margin:0 auto;background:var(--card);
  padding:0;box-shadow:0 18px 50px rgba(11,25,44,.18);
}
.sheet{padding:16mm 14mm 12mm;}

/* ---------- ترويسة وتذييل الشاشة ---------- */
.screen-bar{
  position:sticky;top:0;z-index:9;display:flex;gap:10px;align-items:center;
  justify-content:space-between;padding:10px 18px;background:#0b192c;color:#e2e8f0;
  font-size:9.5pt;border-bottom:2px solid var(--gold);
}
.screen-bar .btn{
  background:var(--gold);color:#0b192c;border:0;border-radius:6px;
  padding:7px 16px;font-family:inherit;font-weight:700;font-size:9.5pt;cursor:pointer;
}
.screen-bar .btn.ghost{background:transparent;color:#e2e8f0;border:1px solid #34506f;}
.screen-bar .btn:hover{filter:brightness(1.06);}

/* ---------- الغلاف ---------- */
.cover{position:relative;padding:18mm 16mm 14mm;min-height:297mm;display:flex;
  flex-direction:column;justify-content:space-between;overflow:hidden;page-break-after:always;}
.cover:before{content:"";position:absolute;inset:0 0 auto 0;height:9mm;
  background:linear-gradient(90deg,var(--navy) 0%,var(--navy-2) 55%,var(--gold) 55.2%,var(--gold) 100%);}
.cover:after{content:"";position:absolute;left:-40mm;bottom:-55mm;width:120mm;height:120mm;
  border-radius:50%;background:radial-gradient(circle at 30% 30%,#f3f6fa 0%,rgba(243,246,250,0) 70%);}
.cover-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8mm;position:relative;z-index:2;}
.cover-head .inst{font-size:10pt;font-weight:700;color:var(--navy);line-height:1.5;max-width:88mm;}
.cover-head .inst span{display:block;font-weight:600;color:var(--muted);font-size:8.6pt;line-height:1.5;}
.cover-head .crest-cap{color:var(--gold);}
.crest{width:26mm;height:26mm;border-radius:50%;border:1.2mm solid var(--gold);
  background:#fff;color:#fff;display:flex;align-items:center;justify-content:center;
  font-size:16pt;font-weight:800;letter-spacing:.5pt;box-shadow:0 6px 18px rgba(11,25,44,.22);
  overflow:hidden;padding:.6mm;}
.crest img{width:100%;height:100%;object-fit:contain;display:block;}
.crest-cap{text-align:center;font-size:8pt;font-weight:700;color:var(--gold);margin-top:2mm;}
.cover-mid{position:relative;z-index:2;margin-top:16mm;}
.cover-kicker{display:inline-block;border:1px solid var(--gold);color:#8a6a14;
  background:var(--gold-soft);border-radius:999px;padding:2.5mm 6mm;font-size:8.5pt;font-weight:700;}
.cover h1{font-size:27pt;line-height:1.35;color:var(--navy);margin:8mm 0 4mm;font-weight:800;letter-spacing:-.2pt;}
.cover h2{font-size:15pt;color:var(--gold);margin:0 0 3mm;font-weight:700;}
.cover-sub{font-size:11pt;color:var(--muted);max-width:150mm;}
.cover-meta{display:grid;grid-template-columns:repeat(2,1fr);gap:0;margin-top:14mm;
  border:1px solid var(--line);border-radius:3mm;overflow:hidden;position:relative;z-index:2;}
.cover-meta div{padding:3.5mm 5mm;border-bottom:1px solid var(--line-soft);}
.cover-meta div:nth-child(odd){border-left:1px solid var(--line-soft);}
.cover-meta small{display:block;color:var(--muted);font-size:8pt;font-weight:600;}
.cover-meta b{color:var(--navy);font-size:10pt;font-weight:700;}
.cover-foot{position:relative;z-index:2;border-top:2px solid var(--navy);padding-top:4mm;
  display:flex;justify-content:space-between;align-items:flex-end;gap:8mm;}
.confidential{font-size:8pt;color:var(--muted);max-width:95mm;line-height:1.6;}
.class-tag{background:var(--navy);color:#fff;border-radius:2mm;padding:2mm 5mm;
  font-size:8.5pt;font-weight:700;white-space:nowrap;}

/* ---------- عناوين الأقسام ---------- */
.section{page-break-inside:auto;}
.section + .section{margin-top:6mm;}
h2.sec{display:flex;align-items:center;gap:3mm;font-size:14pt;color:var(--navy);
  margin:0 0 4mm;padding-bottom:2.5mm;border-bottom:2px solid var(--gold);font-weight:800;}
h2.sec .num{display:inline-flex;align-items:center;justify-content:center;min-width:8mm;height:8mm;
  border-radius:2mm;background:var(--navy);color:#fff;font-size:10pt;font-weight:700;}
h3{font-size:11pt;color:var(--navy);margin:5mm 0 2mm;font-weight:700;}
p{margin:0 0 3mm;}
.lead{font-size:11pt;color:var(--ink);}
.muted{color:var(--muted);}
.small{font-size:8.2pt;overflow-wrap:anywhere;word-break:break-word;white-space:normal;line-height:1.55;}
.reasons-cell .reason{margin:0 0 .8mm 0;padding-inline-start:0;}
.reasons-cell .reason:last-child{margin-bottom:0;}
.evidence-cell{direction:ltr;text-align:right;unicode-bidi:plaintext;}
.page-break{page-break-before:always;}

/* ---------- مؤشرات ---------- */
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:3mm;margin:0 0 5mm;}
.kpi{border:1px solid var(--line);border-radius:3mm;padding:4mm;background:var(--card);text-align:center;}
.kpi .v{font-size:20pt;font-weight:800;color:var(--navy);line-height:1.2;}
.kpi .l{font-size:8.5pt;color:var(--muted);font-weight:600;margin-top:1mm;}
.kpi.ok .v{color:var(--ok);} .kpi.warn .v{color:var(--warn);} .kpi.bad .v{color:var(--bad);}
.kpi.gold{background:linear-gradient(160deg,#0b192c 0%,#16365c 100%);border-color:var(--navy);}
.kpi.gold .v{color:#fff;} .kpi.gold .l{color:#c9d6e6;}
.kpi.gold .u{font-size:10pt;color:var(--gold);}

/* ---------- لوحات ورسوم ---------- */
.grid-2{display:grid;grid-template-columns:1.15fr .85fr;gap:5mm;align-items:start;}
.panel{border:1px solid var(--line);border-radius:3mm;padding:4mm 4.5mm;background:var(--card);}
.panel-title{font-size:9.5pt;font-weight:700;color:var(--navy);margin:0 0 3mm;
  display:flex;justify-content:space-between;align-items:center;}
.donut-wrap{display:flex;align-items:center;gap:5mm;}
.legend{display:grid;gap:2mm;font-size:8.8pt;flex:1;}
.legend .row{display:flex;align-items:center;gap:2.5mm;}
.dot{width:3mm;height:3mm;border-radius:50%;flex:0 0 auto;}
.legend .n{margin-inline-start:auto;font-weight:700;color:var(--navy);}

.bars{display:grid;gap:2.6mm;}
.bar-row{display:grid;grid-template-columns:52mm 1fr 12mm;gap:3mm;align-items:center;font-size:8.8pt;}
.bar-row .name{color:var(--body);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.track{height:4mm;background:#eef2f7;border-radius:999px;overflow:hidden;}
.fill{height:100%;border-radius:999px;background:linear-gradient(90deg,#0b192c,#1d4573);}
.fill.ok{background:linear-gradient(90deg,#047857,#10b981);}
.fill.warn{background:linear-gradient(90deg,#b45309,#f59e0b);}
.fill.bad{background:linear-gradient(90deg,#b91c1c,#ef4444);}
.bar-row .val{text-align:left;font-weight:700;color:var(--navy);}

/* ---------- تنبيهات ---------- */
.callout{border:1px solid var(--line);border-inline-start:1.4mm solid var(--navy);
  border-radius:2mm;padding:3.5mm 4.5mm;margin:0 0 4mm;background:var(--wash);font-size:9.6pt;}
.callout.ok{background:var(--ok-bg);border-color:var(--ok-line);border-inline-start-color:var(--ok);}
.callout.warn{background:var(--warn-bg);border-color:var(--warn-line);border-inline-start-color:var(--warn);}
.callout.bad{background:var(--bad-bg);border-color:var(--bad-line);border-inline-start-color:var(--bad);}
.callout b{color:var(--navy);}
.callout p:last-child{margin-bottom:0;}

/* ---------- جداول ---------- */
table{width:100%;border-collapse:collapse;font-size:8.8pt;margin:0 0 4mm;}
thead{display:table-header-group;}
tr{page-break-inside:avoid;}
th{background:var(--navy);color:#fff;font-weight:700;padding:2.4mm 2.2mm;text-align:right;
  border:1px solid #1d3550;font-size:8.4pt;overflow-wrap:anywhere;word-break:break-word;}
td{padding:2.2mm 2.2mm;border:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere;word-break:break-word;}
tbody tr:nth-child(even) td{background:#fafcfe;}
td.c,th.c{text-align:center;}
td.code{font-weight:700;color:var(--navy);white-space:nowrap;font-family:'ZU Cairo',Tahoma,sans-serif;}
table.fixed{table-layout:fixed;}
table.fixed td,table.fixed th{overflow-wrap:anywhere;}
.tbl-caption{font-size:8.5pt;color:var(--muted);margin:-2mm 0 4mm;}

/* ---------- شارات الحالة ---------- */
.pill{display:inline-block;border-radius:999px;padding:1mm 3mm;font-size:7.8pt;font-weight:700;
  border:1px solid transparent;white-space:nowrap;}
.pill.ok{background:var(--ok-bg);color:var(--ok);border-color:var(--ok-line);}
.pill.warn{background:var(--warn-bg);color:var(--warn);border-color:var(--warn-line);}
.pill.bad{background:var(--bad-bg);color:var(--bad);border-color:var(--bad-line);}
.pill.neutral{background:#f1f5f9;color:#475569;border-color:#cbd5e1;}
.pill.none{background:#f8fafc;color:#64748b;border-color:#e2e8f0;}
.tag{display:inline-block;font-size:7.5pt;font-weight:700;color:#8a6a14;background:var(--gold-soft);
  border:1px solid #e8d394;border-radius:1.5mm;padding:.6mm 2mm;margin-inline-start:1.5mm;}

/* ---------- قوائم ---------- */
ul.clean{margin:0 0 4mm;padding-inline-start:5mm;}
ul.clean li{margin-bottom:1.8mm;}
ul.clean li::marker{color:var(--gold);}

/* ---------- ضبط الوثيقة / التوقيعات ---------- */
.toc{display:grid;grid-template-columns:1fr 1fr;gap:2mm 8mm;font-size:9.4pt;}
.toc div{display:flex;gap:3mm;padding:1.6mm 0;border-bottom:1px dotted var(--line);}
.toc b{color:var(--gold);min-width:6mm;}
.sig-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:5mm;margin-top:6mm;}
.sig{border:1px solid var(--line);border-radius:3mm;padding:4mm;min-height:34mm;
  display:flex;flex-direction:column;justify-content:space-between;page-break-inside:avoid;}
.sig .role{font-size:9pt;font-weight:700;color:var(--navy);}
.sig .hint{font-size:8pt;color:var(--muted);}
.sig .line{border-top:1px dashed #b9c6d8;margin-top:10mm;padding-top:1.6mm;font-size:7.8pt;color:var(--muted);}
.seal{border:1.2mm dashed var(--gold);border-radius:50%;width:32mm;height:32mm;display:flex;
  align-items:center;justify-content:center;color:var(--gold);font-size:7.5pt;font-weight:700;
  text-align:center;line-height:1.4;margin:2mm auto 0;}

/* ---------- الطباعة ---------- */
@page{size:A4;margin:14mm 13mm 18mm;}
@media print{
  body{background:#fff;font-size:10pt;}
  .doc{width:auto;box-shadow:none;margin:0;min-height:0;}
  .screen-bar{display:none !important;}
  .sheet{padding:0;}
  .page-end{page-break-after:always;}
  .cover{min-height:246mm;padding:4mm 0 0;}
  h2.sec{page-break-after:avoid;}
  .kpis,.grid-2,.panel,.callout,.sig{page-break-inside:avoid;}
  a{color:inherit;text-decoration:none;}
}
"""


# --------------------------------------------------------------------------
# مكوّنات بصرية
# --------------------------------------------------------------------------
_CREST_DATA_URI = None


def _crest_data_uri() -> str:
    global _CREST_DATA_URI
    if _CREST_DATA_URI is None:
        crest_path = os.path.join(BASE_DIR, "static", "zu-crest.png")
        if os.path.exists(crest_path):
            with open(crest_path, "rb") as fh:
                _CREST_DATA_URI = "data:image/png;base64," + base64.b64encode(fh.read()).decode()
        else:
            _CREST_DATA_URI = ""
    return _CREST_DATA_URI


def crest(size: int = 26) -> str:
    uri = _crest_data_uri()
    if uri:
        return (
            f'<div class="crest" style="width:{size}mm;height:{size}mm;">'
            f'<img src="{uri}" alt="شعار جامعة الزرقاء" /></div>'
        )
    return (
        f'<div class="crest" style="width:{size}mm;height:{size}mm;'
        f'font-size:{max(12, size // 2)}pt;">ZU</div>'
    )


def donut(counts: dict, total: int, center_value: str = "", center_label: str = "") -> str:
    """رسم دائري مجوّف بنسب الحالات — بلا نصوص داخل SVG لضمان طباعة عربية سليمة."""
    radius, stroke = 60, 20
    circ = 2 * 3.14159265 * radius
    offset = 0.0
    segs = []
    for key in STATUS_ORDER:
        value = counts.get(key, 0)
        if not value or not total:
            continue
        frac = value / total
        segs.append(
            f'<circle cx="80" cy="80" r="{radius}" fill="none" '
            f'stroke="{STATUS_META[key][2]}" stroke-width="{stroke}" '
            f'stroke-dasharray="{circ * frac:.2f} {circ:.2f}" '
            f'stroke-dashoffset="{-offset:.2f}" />'
        )
        offset += circ * frac
    if not segs:
        segs.append(
            f'<circle cx="80" cy="80" r="{radius}" fill="none" stroke="#e2e8f0" '
            f'stroke-width="{stroke}" />'
        )
    center = ""
    if center_value:
        center = (
            f'<text x="80" y="76" text-anchor="middle" font-size="19" font-weight="700" '
            f'fill="{NAVY}" font-family="ZU Cairo, Tahoma, sans-serif">{e(center_value)}</text>'
            f'<text x="80" y="92" text-anchor="middle" font-size="8" '
            f'fill="#5b6b80" font-family="ZU Cairo, Tahoma, sans-serif">{e(center_label)}</text>'
        )
    return (
        '<svg width="160" height="160" viewBox="0 0 160 160">'
        '<circle cx="80" cy="80" r="60" fill="none" stroke="#eef2f7" stroke-width="20" />'
        f'<g transform="rotate(-90 80 80)">{"".join(segs)}</g>{center}</svg>'
    )


def donut_block(counts: dict, total: int, center_value: str = "",
                center_label: str = "") -> str:
    return ('<div class="donut-wrap">' + donut(counts, total, center_value, center_label)
            + legend(counts, total) + "</div>")


def legend(counts: dict, total: int) -> str:
    rows = []
    for key in STATUS_ORDER:
        label, tone, color = STATUS_META[key]
        value = counts.get(key, 0)
        share = f"{round(100 * value / total)}%" if total else "0%"
        rows.append(
            f'<div class="row"><span class="dot" style="background:{color}"></span>'
            f'<span>{e(label)}</span><span class="n">{value}'
            f'<span class="muted small"> ({share})</span></span></div>'
        )
    return '<div class="legend">' + "".join(rows) + "</div>"


def bar_rows(items) -> str:
    """items: [(label, value, max_value)] — أشرطة بمقياس ثابت وتلوين حسب المستوى."""
    rows = []
    for label, value, top in items:
        ratio = (value / top * 100) if top else 0
        tone = "ok" if value >= 75 else "warn" if value >= 50 else "bad"
        width = max(1.6, min(100.0, ratio)) if value > 0 else 1.6
        rows.append(
            f'<div class="bar-row"><span class="name" title="{e(label)}">{e(label)}</span>'
            f'<span class="track"><span class="fill {tone}" '
            f'style="width:{width:.1f}%"></span></span>'
            f'<span class="val">{value:.1f}%</span></div>'
        )
    return '<div class="bars">' + "".join(rows) + "</div>"


def pill(status: str) -> str:
    label, tone, _ = STATUS_META.get(status, ("—", "none", "#94a3b8"))
    return f'<span class="pill {tone}">{e(label)}</span>'


# --------------------------------------------------------------------------
# هيكل الوثيقة
# --------------------------------------------------------------------------
def _document(title: str, body: str, toolbar: str = "") -> str:
    return (
        "<!DOCTYPE html><html dir=\"rtl\" lang=\"ar\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        f"<title>{e(title)}</title><style>{font_css()}{STYLE}</style>"
        "<script src=\"/report-actions.js\" defer></script></head><body>"
        f"{toolbar}<div class=\"doc\">{body}</div></body></html>"
    )


def toolbar(print_href: str = "", pdf_href: str = "") -> str:
    actions = ['<button class="btn" id="zu-print-btn" type="button">طباعة / حفظ PDF</button>']
    if pdf_href:
        actions.insert(0, f'<a class="btn" href="{e(pdf_href)}" download>تنزيل نسخة PDF معتمدة</a>')
    return (
        '<div class="screen-bar"><span>وثيقة رسمية — تصدير PDF يتضمن ترويسة وتذييل '
        'وترقيم صفحات تلقائي.</span><span style="display:flex;gap:8px">'
        + "".join(actions) + "</span></div>"
    )


def cover(doc_ref: str, doc_title: str, subject: str, subtitle: str,
          meta: list, classification: str = "داخلي — للاستخدام الرسمي") -> str:
    meta_html = "".join(
        f'<div><small>{e(k)}</small><b>{e(v)}</b></div>' for k, v in meta
    )
    return f"""
<div class="cover">
  <div class="cover-head">
    <div class="inst">{e(INST_AR[0])}<span>{e(INST_AR[1])}</span>
      <span>{e(INST_AR[2])} — {e(INST_AR[3])}</span></div>
    <div>{crest(26)}<div class="crest-cap">ISO 21001:2025</div></div>
    <div class="inst doc-id" style="text-align:left;direction:ltr">
      <b style="color:#c59b27;font-size:11pt">ZARQA UNIVERSITY</b>
      <span>Document No.</span>
      <span style="color:#0b192c;font-weight:700;font-size:9pt">{e(doc_ref)}</span>
    </div>
  </div>

  <div class="cover-mid">
    <span class="cover-kicker">تقرير تدقيق داخلي معتمد</span>
    <h1>{e(doc_title)}</h1>
    <h2>{e(subject)}</h2>
    <p class="cover-sub">{e(subtitle)}</p>
    <div class="cover-meta">{meta_html}</div>
  </div>

  <div class="cover-foot">
    <div class="confidential">هذه الوثيقة صادرة عن {e(INST_AR[2])} — {e(INST_AR[3])}
      في {e(INST_AR[1])}، وتُعامل وفق سياسة ضبط الوثائق والسجلات المعتمدة.
      لا يجوز نسخها أو تداولها خارج نطاق التدقيق دون إذن كتابي.</div>
    <div class="class-tag">{e(classification)}</div>
  </div>
</div>"""


def section_title(number: str, title: str) -> str:
    return f'<h2 class="sec"><span class="num">{e(number)}</span>{e(title)}</h2>'


def doc_control_block(doc_ref: str, generated: datetime, subject: str,
                      revision: str = "00") -> str:
    """صفحة ضبط الوثيقة: الإصدارات، الاعتماد، التوزيع، المصطلحات، المحتويات."""
    today = arabic_date(generated)
    return f"""
<div class="sheet page-end">
  {section_title('0', 'ضبط الوثيقة والاعتماد')}

  <h3>سجل الإصدارات</h3>
  <table>
    <thead><tr><th style="width:22mm">الإصدار</th><th style="width:30mm">التاريخ</th>
      <th>وصف التعديل</th><th style="width:38mm">جهة الإصدار</th></tr></thead>
    <tbody>
      <tr><td class="code c">{e(revision)}</td><td class="c">{e(today)}</td>
        <td>الإصدار الأول — تقرير تدقيق داخلي لـ{e(subject)}</td>
        <td>{e(INST_AR[3])}</td></tr>
    </tbody>
  </table>

  <h3>سجل الاعتماد</h3>
  <p class="muted small">تُستكمل توقيعات الإعداد والمراجعة والاعتماد في القسم (9) من هذا
    التقرير، وتُحفظ النسخة الأصلية الموقّعة لدى {e(INST_AR[3])}.</p>

  <h3>قائمة التوزيع</h3>
  <table>
    <thead><tr><th style="width:20mm">النسخة</th><th>الجهة المستلمة</th>
      <th style="width:30mm">الصيغة</th><th style="width:34mm">ملاحظات</th></tr></thead>
    <tbody>
      <tr><td class="c">01</td><td>{e(subject)}</td><td class="c">PDF</td><td>للعلم والتنفيذ</td></tr>
      <tr><td class="c">02</td><td>{e(INST_AR[2])} — {e(INST_AR[3])}</td><td class="c">PDF</td><td>النسخة الأصلية</td></tr>
      <tr><td class="c">03</td><td>ديوان رئاسة الجامعة</td><td class="c">PDF</td><td>للاطلاع</td></tr>
    </tbody>
  </table>

  <h3>المصطلحات والاختصارات</h3>
  <table>
    <thead><tr><th style="width:26mm">الاختصار</th><th>المعنى</th></tr></thead>
    <tbody>
      <tr><td class="code c">EOMS</td><td>نظام إدارة المنظمات التعليمية وفق المواصفة ISO 21001:2025</td></tr>
      <tr><td class="code c">NC</td><td>عدم مطابقة — عدم استيفاء متطلب من متطلبات المواصفة</td></tr>
      <tr><td class="code c">CAR / CAPA</td><td>إجراء تصحيحي ووقائي — معالجة السبب الجذري لعدم المطابقة ومنع تكراره</td></tr>
      <tr><td class="code c">OFI</td><td>فرصة تحسين — ملاحظة لا ترقى إلى عدم مطابقة</td></tr>
      <tr><td class="code c">KPI</td><td>مؤشر أداء رئيسي</td></tr>
      <tr><td class="code c">ZU/QP45</td><td>نموذج إجراء معتمد لتقييم الامتحانات (ورقي/إلكتروني)</td></tr>
    </tbody>
  </table>

  <h3>محتويات التقرير</h3>
  <div class="toc">
    <div><b>1</b><span>الملخص التنفيذي</span></div>
    <div><b>2</b><span>نطاق التدقيق ومعاييره ومنهجيته</span></div>
    <div><b>3</b><span>النتائج العامة ومؤشرات الامتثال</span></div>
    <div><b>4</b><span>سجل نتائج فحص المعايير</span></div>
    <div><b>5</b><span>حالات عدم المطابقة والإجراءات التصحيحية</span></div>
    <div><b>6</b><span>أولويات المعالجة ونقاط القوة</span></div>
    <div><b>7</b><span>الخلاصة والتوصية</span></div>
    <div><b>8</b><span>سجل القرارات والتكامل المؤسسي</span></div>
    <div><b>9</b><span>المصادقة والتوقيعات</span></div>
    <div><b>م</b><span>ملحق: سجل الأدلة المرفوعة</span></div>
  </div>
</div>"""


def signatures_block(subject: str, sec_num: str = "9") -> str:
    return f"""
<div class="section avoid">
  {section_title(sec_num, 'المصادقة والتوقيعات')}
  <p class="muted small">تُعد هذه الوثيقة نافذة بعد استكمال توقيعات سجل الاعتماد،
    وتُحفظ النسخة الأصلية لدى {e(INST_AR[3])} وفق مدة الاستبقاء المعتمدة.</p>
  <div class="sig-grid">
    <div class="sig"><div><div class="role">مدقق الأيزو المعتمد</div>
      <div class="hint">إعداد التقرير ومراجعة الأدلة</div></div>
      <div class="line">الاسم والتوقيع والتاريخ</div></div>
    <div class="sig"><div><div class="role">رئيس فريق التدقيق الداخلي</div>
      <div class="hint">مراجعة النتائج والنزاهة</div></div>
      <div class="line">الاسم والتوقيع والتاريخ</div></div>
    <div class="sig"><div><div class="role">مدير عمادة التطوير وضمان الجودة</div>
      <div class="hint">الاعتماد النهائي</div></div>
      <div class="line">الاسم والتوقيع والتاريخ</div></div>
  </div>
  <div class="seal">خاتم<br>{e(INST_AR[3])}</div>
  <p class="small muted" style="text-align:center;margin-top:2mm">
    وثيقة صادرة إلكترونياً من {e(SYSTEM_NAME)} — {e(subject)}</p>
</div>"""


def kpi(label: str, value: str, css: str = "", unit: str = "") -> str:
    unit_html = f'<span class="u">{e(unit)}</span>' if unit else ""
    return f'<div class="kpi {css}"><div class="v">{e(value)}{unit_html}</div>' \
           f'<div class="l">{e(label)}</div></div>'


def fmt_score(value) -> str:
    try:
        return f"{float(value):.1f}"
    except (TypeError, ValueError):
        return "—"


def car_due(generated: datetime, days: int) -> str:
    return arabic_date(generated + timedelta(days=days))


# --------------------------------------------------------------------------
# التقرير المؤسسي للجهة الواحدة
# --------------------------------------------------------------------------
def render_unit_report(data: dict) -> str:
    unit = data["unit"]
    standards = data["standards"]
    generated = data.get("generated_at") or datetime.now()
    doc_ref = data["doc_ref"]
    subject = unit["name"]
    period = data.get("audit_period", "2025/2026")

    statuses = [s.get("status") or "no_evidence" for s in standards]
    counts = counts_of(statuses)
    total = len(standards)
    pairs = list(zip(statuses, [s.get("score") or 0.0 for s in standards]))
    pct = pct_of(pairs)
    level = level_of(pct)
    nc_count = counts["غير مطابق"] + counts["غير مقروء"] + counts["no_evidence"]
    ready = pct >= READY_PCT and nc_count == 0

    by_section = {}
    for s in standards:
        by_section.setdefault(s.get("section") or "مشترك", []).append(s)
    section_rows = []
    for name, items in sorted(by_section.items(), key=lambda kv: -len(kv[1])):
        sp = pct_of([(i.get("status") or "no_evidence", i.get("score") or 0) for i in items])
        section_rows.append((name, sp, 100.0, len(items)))

    ordered = sorted(standards, key=lambda s: (
        STATUS_ORDER.index(s.get("status") or "no_evidence"),
        -(s.get("score") or 0), s.get("code") or ""))

    strengths = [s for s in ordered if s.get("status") == "مطابق"]
    ncs = [s for s in ordered if s.get("status") in ("غير مطابق", "no_evidence")]
    ofis = [s for s in ordered if s.get("status") in ("ملاحظات", "غير مقروء")]

    top_weak = "، ".join(f"{s['code']} — {s['title']}" for s in ncs[:4]) or "لا يوجد"
    top_strong = "، ".join(f"{s['code']} — {s['title']}" for s in strengths[:4]) or "لم يُعتمد بند بعد"

    verdict_tone = "ok" if ready else ("warn" if pct >= 50 else "bad")
    verdict_text = (
        f"<b>النتيجة:</b> نسبة الامتثال المرجّحة {pct}% ({level}). "
        + (f"تستوفي الجهة الحد الأدنى للجاهزية ({READY_PCT}%) مع خلوّها من حالات عدم المطابقة، "
           "ويُوصى بالانتقال إلى مرحلة التحقق الخارجي."
           if ready else
           f"لا تستوفي الجهة حدّ الجاهزية للاعتماد ({READY_PCT}%)؛ يلزم إغلاق "
           f"{nc_count} حالة عدم مطابقة و{counts['ملاحظات']} ملاحظة قبل التحقق الخارجي.")
    )

    kpis = "".join([
        kpi("نسبة الامتثال المرجّحة", f"{pct}", "gold", "%"),
        kpi("بنود مطابقة معتمدة", str(counts["مطابق"]), "ok"),
        kpi("ملاحظات وفرص تحسين", str(counts["ملاحظات"]), "warn"),
        kpi("حالات عدم مطابقة", str(nc_count), "bad"),
    ])

    rows = []
    for i, s in enumerate(ordered, 1):
        status = s.get("status") or "no_evidence"
        override = ('<span class="tag">حكم شعبة الأيزو</span>'
                    if s.get("overridden") else "")
        notes = pick_reasons(s.get("reasons"), 3, 150)
        notes = [n for n in notes if n]
        reasons = "".join(f"<div class='reason'>• {e(r)}</div>" for r in notes) or "—"
        evidence_name = s.get("filename") or "—"
        rows.append(
            f"<tr><td class='c'>{i}</td><td class='code'>{e(s.get('code'))}</td>"
            f"<td class='small'><b>{e(s.get('title'))}</b>{override}</td>"
            f"<td class='c'>{pill(status)}</td>"
            f"<td class='c'>{fmt_score(s.get('score'))}</td>"
            f"<td class='small evidence-cell'>{e(evidence_name)}</td>"
            f"<td class='small reasons-cell'>{reasons}</td></tr>"
        )

    cars = []
    for n, s in enumerate(ncs, 1):
        severity = "رئيسية" if s.get("status") == "غير مطابق" else "بلا دليل"
        evidence = clean_reason((s.get("evidence") or "").strip(), 90)
        action = (f"توفير الأدلة الموضوعية المطلوبة: {evidence}"
                  if evidence else
                  "توفير الأدلة الموضوعية الداعمة للبند واعتمادها من المسؤول المختص")
        finding_items = pick_reasons(s.get("reasons"), 3, 150)
        finding = "".join(f"<div class='reason'>• {e(r)}</div>" for r in finding_items if r) or "لم تُرفع أدلة داعمة للبند حتى تاريخ التقرير."
        cars.append(
            f"<tr><td class='code c'>CAR-{n:02d}</td>"
            f"<td class='code'>{e(s.get('code'))}</td>"
            f"<td class='small'><b>{e(s.get('title'))}</b><div class='muted reasons-cell'>{finding}</div></td>"
            f"<td class='small'>{e(action)}</td>"
            f"<td class='c'>{e(severity)}</td>"
            f"<td class='c small'>{e(fmt_date(generated + timedelta(days=30)))}</td>"
            f"<td class='c'><span class='pill bad'>مفتوح</span></td></tr>"
        )

    priority_rows = []
    for label, items, tone, action in [
        ("عالية", ncs, "bad", "معالجة فورية خلال 30 يوماً وإعادة رفع الأدلة"),
        ("متوسطة", ofis, "warn", "تحسين خلال 60 يوماً مع متابعة دورية"),
        ("منخفضة", strengths, "ok", "الحفاظ على الأدلة وتحديثها سنوياً"),
    ]:
        names = "، ".join(f"{s['code']} {s['title']}" for s in items) or "—"
        priority_rows.append(
            f"<tr><td class='c'><span class='pill {tone}'>{label}</span></td>"
            f"<td class='c'>{len(items)}</td><td>{e(names)}</td>"
            f"<td class='small'>{e(action)}</td></tr>"
        )

    evidence_rows = [
        f"<tr><td class='code c'>{e(s.get('code'))}</td><td>{e(s.get('title'))}</td>"
        f"<td class='small'>{e(s.get('filename') or 'لم يُرفع دليل')}</td>"
        f"<td class='c small'>{e(fmt_date(s.get('last_at')))}</td>"
        f"<td class='c'>{pill(s.get('status') or 'no_evidence')}</td></tr>"
        for s in standards
    ]

    cover_html = cover(
        doc_ref,
        "تقرير التدقيق الداخلي النهائي",
        subject,
        f"تقييم مدى مطابقة {subject} لمتطلبات المواصفة الدولية {STANDARD_NAME} "
        f"لنظام إدارة المنظمات التعليمية، وفق خطة التدقيق الداخلي للعام {period}.",
        [("رقم الوثيقة", doc_ref), ("تاريخ الإصدار", arabic_date(generated)),
         ("الإصدار", "00"), ("نوع التدقيق", "تدقيق داخلي — من الدرجة الأولى"),
         ("المعيار المرجعي", STANDARD_NAME), ("فترة التدقيق", period),
         ("الجهة المدقّقة", subject), ("التصنيف", "داخلي — للاستخدام الرسمي")],
    )

    body = f"""
{toolbar(pdf_href=data.get("pdf_url", ""))}
{cover_html}
{doc_control_block(doc_ref, generated, subject)}

<div class="sheet">
  {section_title('1', 'الملخص التنفيذي')}
  <p class="lead">أُجري هذا التدقيق الداخلي على <b>{e(subject)}</b> بهدف التحقق الموضوعي من
    استيفاء متطلبات المواصفة {e(STANDARD_NAME)} وأدلة العمل المعتمدة في جامعة الزرقاء،
    وقد شمل <b>{total}</b> بنداً تدقيقياً موزعة على المحاور المشتركة والمحاور التخصصية للجهة.</p>
  <div class="kpis">{kpis}</div>
  <div class="callout {verdict_tone}"><p>{verdict_text}</p></div>
  <div class="grid-2">
    <div class="panel">
      <div class="panel-title">توزيع نتائج البنود التدقيقية
        <span class="muted small">{total} بنداً</span></div>
      {donut_block(counts, total, f"{pct}%", "نسبة الامتثال")}
    </div>
    <div class="panel">
      <div class="panel-title">أبرز الملاحظات</div>
      <p class="small"><b>أقوى البنود:</b> {e(top_strong)}</p>
      <p class="small"><b>أضعف البنود:</b> {e(top_weak)}</p>
      <p class="small"><b>إجمالي الإجراءات التصحيحية المطلوبة:</b> {len(ncs)}</p>
      <p class="small"><b>الجهة المسؤولة عن المعالجة:</b> {e(subject)}</p>
      <p class="small"><b>مدة المعالجة المقترحة:</b> 30 يوماً من تاريخ الإصدار</p>
    </div>
  </div>

  <div class="section page-break">
    {section_title('2', 'نطاق التدقيق ومعاييره ومنهجيته')}
    <h3>2.1 نطاق التدقيق</h3>
    <p>يغطي التدقيق جميع البنود المرتبطة بـ{e(subject)} في نظام التدقيق الداخلي،
      والبالغ عددها <b>{total}</b> بنداً، وتشمل المحاور التالية:
      {e("، ".join(sorted(by_section.keys())))}.</p>

    <h3>2.2 معايير التدقيق</h3>
    <ul class="clean">
      <li>المواصفة الدولية {e(STANDARD_NAME)} — أنظمة إدارة المنظمات التعليمية.</li>
      <li>كتاب تعليمات التدقيق الداخلي المعتمد في جامعة الزرقاء.</li>
      <li>قوائم فحص الجهة والأدلة الموضوعية المطلوبة لكل بند.</li>
      <li>النماذج المعتمدة لتقييم الامتحانات (ZU/QP45F005 الورقي و ZU/QP45F006 الإلكتروني).</li>
    </ul>

    <h3>2.3 المنهجية وأسلوب التقييم</h3>
    <p>اعتمد الفريق على فحص الأدلة المرفوعة إلكترونياً لكل بند، وتحليل مدى تغطيتها
      لمتطلبات البند ومفاهيمه الأساسية، مع مراجعة بشرية من شعبة الأيزو تحكم على نتيجة
      المحرك الآلي عند الحاجة. ويُحسب الامتثال بأوزان معتمدة:</p>
    <table>
      <thead><tr><th style="width:40mm">نتيجة البند</th><th style="width:26mm">الوزن</th>
        <th>الدلالة التدقيقية</th></tr></thead>
      <tbody>
        <tr><td>{pill('مطابق')}</td><td class="c">100%</td>
          <td>الأدلة المرفوعة تغطي متطلبات البند تغطية موثقة وكافية.</td></tr>
        <tr><td>{pill('ملاحظات')}</td><td class="c">40%</td>
          <td>تغطية جزئية أو قصور في التوثيق يستوجب تحسيناً دون وقف الاعتماد.</td></tr>
        <tr><td>{pill('غير مطابق')}</td><td class="c">0%</td>
          <td>عدم استيفاء متطلب البند ويستوجب إجراءً تصحيحياً موثقاً.</td></tr>
        <tr><td>{pill('غير مقروء')}</td><td class="c">0%</td>
          <td>تعذّر التحليل الآلي للملف — يلزم تفتيش يدوي أو إعادة إرسال بصيغة مقروءة.</td></tr>
        <tr><td>{pill('no_evidence')}</td><td class="c">0%</td>
          <td>لم يُرفع أي دليل داعم للبند حتى تاريخ إصدار التقرير.</td></tr>
      </tbody>
    </table>
    <p class="muted small">ملاحظة منهجية: نسبة الامتثال النهائية هي متوسط أوزان البنود،
      ولا تُمنح أي نقاط لبنود غير المطابقة أو غير الموثقة، التزاماً بمبدأ الحذر التدقيقي.</p>
  </div>

  <div class="section page-break">
    {section_title('3', 'النتائج العامة ومؤشرات الامتثال')}
    <div class="grid-2">
      <div class="panel">
        <div class="panel-title">الأداء حسب محاور التدقيق</div>
        {bar_rows([(n, p, 100.0) for n, p, _t, _c in section_rows])}
      </div>
      <div class="panel">
        <div class="panel-title">ملخص الأعداد</div>
        <table style="margin:0">
          <thead><tr><th>البند</th><th class="c" style="width:20mm">العدد</th></tr></thead>
          <tbody>
            <tr><td>إجمالي البنود المدقّقة</td><td class="c">{total}</td></tr>
            <tr><td>بنود مطابقة</td><td class="c">{counts['مطابق']}</td></tr>
            <tr><td>ملاحظات / فرص تحسين</td><td class="c">{counts['ملاحظات']}</td></tr>
            <tr><td>بنود غير مطابقة</td><td class="c">{counts['غير مطابق']}</td></tr>
            <tr><td>بنود بلا دليل مرفوع</td><td class="c">{counts['no_evidence']}</td></tr>
            <tr><td>ملفات غير قابلة للقراءة الآلية</td><td class="c">{counts['غير مقروء']}</td></tr>
            <tr><td><b>نسبة الامتثال المرجّحة</b></td><td class="c"><b>{pct}%</b></td></tr>
            <tr><td><b>مستوى الامتثال</b></td><td class="c"><b>{e(level)}</b></td></tr>
          </tbody>
        </table>
      </div>
    </div>
    <div class="callout"><p><b>قراءة النتيجة:</b> تُظهر المؤشرات أن {counts['مطابق']} بنداً
      من أصل {total} بنداً قد استوفت متطلباتها بأدلة معتمدة، بينما يتركّز القصور في
      {counts['غير مطابق']} بنداً غير مطابق و{counts['no_evidence']} بنداً بلا دليل مرفوع،
      وهو ما يفسّر بلوغ النسبة {pct}%.</p></div>
  </div>

  <div class="section page-break">
    {section_title('4', 'سجل نتائج فحص المعايير')}
    <table class="fixed">
      <colgroup>
        <col style="width:8mm">
        <col style="width:14mm">
        <col style="width:34mm">
        <col style="width:20mm">
        <col style="width:14mm">
        <col style="width:32mm">
        <col>
      </colgroup>
      <thead><tr><th class="c">#</th><th>الرمز</th>
        <th>اسم البند</th><th class="c">النتيجة</th>
        <th class="c">النسبة</th><th>الدليل المرفوع</th>
        <th>حيثيات التقييم</th></tr></thead>
      <tbody>{''.join(rows)}</tbody>
    </table>
    <p class="tbl-caption">تُعرض النتيجة النهائية المعتمدة (حكم شعبة الأيزو يعلو على نتيجة
      المحرك الآلي عند اختلافهما).</p>
  </div>

  <div class="section page-break">
    {section_title('5', 'حالات عدم المطابقة والإجراءات التصحيحية')}
    {('<p>لا توجد حالات عدم مطابقة مسجّلة حتى تاريخ إصدار التقرير.</p>'
      if not cars else
      '<table class="fixed"><colgroup>'
      '<col style="width:16mm"><col style="width:12mm"><col style="width:42mm">'
      '<col><col style="width:16mm"><col style="width:20mm"><col style="width:14mm">'
      '</colgroup><thead><tr><th class="c">المرجع</th>'
      '<th>البند</th><th>وصف عدم المطابقة</th>'
      '<th>الإجراء التصحيحي المطلوب</th><th class="c">الخطورة</th>'
      '<th class="c">الاستحقاق</th>'
      '<th class="c">الحالة</th></tr></thead><tbody>'
      + ''.join(cars) + '</tbody></table>')}
    <p class="tbl-caption">تلتزم الجهة المدقّقة برفع الأدلة المصحّحة قبل تاريخ الاستحقاق،
      وتُغلق الحالة بعد التحقق من فاعلية الإجراء من شعبة الأيزو.</p>

    {section_title('6', 'أولويات المعالجة ونقاط القوة')}
    <table>
      <thead><tr><th class="c" style="width:22mm">الأولوية</th>
        <th class="c" style="width:16mm">العدد</th><th>البنود</th>
        <th style="width:58mm">الإجراء المقترح</th></tr></thead>
      <tbody>{''.join(priority_rows)}</tbody>
    </table>
    <h3>نقاط القوة المؤكدة</h3>
    {('<ul class="clean">' + ''.join(
        f'<li><b>{e(s["code"])} — {e(s["title"])}:</b> دليل موضوعي معتمد ومستوفٍ للمتطلبات.</li>'
        for s in strengths[:8]) + '</ul>') if strengths else
     '<p class="muted">لم يُعتمد أي بند كمطابق في هذه الدورة — تُعدّ جميع البنود فرصاً للتحسين.</p>'}
  </div>

  <div class="section page-break">
    {section_title('7', 'الخلاصة والتوصية')}
    <p class="lead">بناءً على فحص <b>{total}</b> بنداً تدقيقياً، بلغت نسبة الامتثال المرجّحة
      لجهة <b>{e(subject)}</b> نحو <b>{pct}%</b> بمستوى «{e(level)}»، مع
      <b>{nc_count}</b> حالة عدم مطابقة و<b>{counts['ملاحظات']}</b> ملاحظة تحسين.</p>
    <div class="callout {verdict_tone}"><p>{verdict_text}</p></div>
    <h3>التوصيات</h3>
    <ul class="clean">
      <li>إغلاق حالات عدم المطابقة الواردة في الجدول CAR قبل تاريخ الاستحقاق وتوثيق ذلك.</li>
      <li>اعتماد سجل أدلة محدّث لكل بند، مع تسمية الملفات برمز البند وتاريخ الإصدار.</li>
      <li>تفعيل المتابعة الدورية (ربع سنوية) لمؤشرات الامتثال ورفع تقرير تقدّم لشعبة الأيزو.</li>
      <li>مراجعة البنود ذات الوزن الأعلى في خطة التدقيق قبل التحقق الخارجي.</li>
    </ul>
    <p class="small muted">أُعدّ هذا التقرير آلياً من سجلات نظام التدقيق الداخلي،
      ويعتمد على الأدلة المرفوعة حتى تاريخ الإصدار. أي تعديل لاحق على الأدلة
      يستوجب إصدار نسخة محدّثة من التقرير.</p>
  </div>

  {_render_unit_integration_section(data)}

  {signatures_block(subject, '9')}

  <div class="section page-break">
    {section_title('م', 'ملحق: سجل الأدلة المرفوعة')}
    <table>
      <thead><tr><th class="c" style="width:16mm">الرمز</th><th style="width:52mm">اسم البند</th>
        <th>الملف المرفوع</th><th class="c" style="width:26mm">تاريخ الرفع</th>
        <th class="c" style="width:24mm">النتيجة</th></tr></thead>
      <tbody>{''.join(evidence_rows)}</tbody>
    </table>
  </div>
</div>
"""
    return _document(f"تقرير التدقيق الداخلي — {subject} | {STANDARD_NAME}", body)


# --------------------------------------------------------------------------
# التقرير المؤسسي المجمّع (كل الجهات)
# --------------------------------------------------------------------------
def render_institution_report(data: dict) -> str:
    units = data["units"]
    generated = data.get("generated_at") or datetime.now()
    doc_ref = data["doc_ref"]
    period = data.get("audit_period", "2025/2026")

    total_standards = sum(u["standards_count"] for u in units) or 1
    all_counts = {k: 0 for k in STATUS_ORDER}
    for u in units:
        for key in STATUS_ORDER:
            all_counts[key] += u["counts"].get(key, 0)

    weighted = round(sum(u["progress"] * u["standards_count"] for u in units)
                     / total_standards, 1)
    level = level_of(weighted)
    ranked = sorted(units, key=lambda u: -u["progress"])

    ready = [u for u in ranked if u["progress"] >= READY_PCT and
             (u["counts"].get("غير مطابق", 0)
              + u["counts"].get("غير مقروء", 0)
              + u["counts"].get("no_evidence", 0)) == 0]
    critical = [u for u in ranked if u["progress"] < 40]

    by_section = {}
    for u in units:
        by_section.setdefault(u["section"] or "مشترك", []).append(u)
    section_bars = []
    for name, items in sorted(by_section.items(), key=lambda kv: -len(kv[1])):
        weight = sum(i["standards_count"] for i in items) or 1
        avg = round(sum(i["progress"] * i["standards_count"] for i in items) / weight, 1)
        section_bars.append((f"{name} ({len(items)})", avg, 100.0))

    rows = []
    for i, u in enumerate(ranked, 1):
        nc = u["counts"].get("غير مطابق", 0) + u["counts"].get("no_evidence", 0)
        rows.append(
            f"<tr><td class='c'>{i}</td><td>{e(u['name'])}</td>"
            f"<td class='small'>{e(u['section'] or '—')}</td>"
            f"<td class='c'>{u['standards_count']}</td>"
            f"<td class='c'>{u['counts'].get('مطابق', 0)}</td>"
            f"<td class='c'>{u['counts'].get('ملاحظات', 0)}</td>"
            f"<td class='c'>{nc}</td>"
            f"<td class='c'><b>{u['progress']}%</b></td>"
            f"<td class='c'>{e(level_of(u['progress']))}</td></tr>"
        )

    section_rows = []
    for name, items in sorted(by_section.items(), key=lambda kv: -len(kv[1])):
        weight = sum(i["standards_count"] for i in items) or 1
        avg = round(sum(i["progress"] * i["standards_count"] for i in items) / weight, 1)
        section_rows.append(
            f"<tr><td>{e(name)}</td><td class='c'>{len(items)}</td>"
            f"<td class='c'>{weight}</td><td class='c'><b>{avg}%</b></td>"
            f"<td class='c'>{e(level_of(avg))}</td></tr>"
        )

    cover_html = cover(
        doc_ref,
        "التقرير المؤسسي المجمّع للتدقيق الداخلي",
        "جميع الكليات والعمادات والمراكز والوحدات الإدارية",
        f"تجميع نتائج التدقيق الداخلي لكافة الجهات الخاضعة للمواصفة {STANDARD_NAME} "
        f"في جامعة الزرقاء للعام {period}، مع تحليل الأداء والمقارنة بين الجهات.",
        [("رقم الوثيقة", doc_ref), ("تاريخ الإصدار", arabic_date(generated)),
         ("الإصدار", "00"), ("نوع التقرير", "تقرير مؤسسي مجمّع"),
         ("المعيار المرجعي", STANDARD_NAME), ("فترة التدقيق", period),
         ("عدد الجهات", f"{len(units)} جهة"), ("التصنيف", "داخلي — للاستخدام الرسمي")],
    )

    body = f"""
{toolbar(pdf_href=data.get("pdf_url", ""))}
{cover_html}
{doc_control_block(doc_ref, generated, "جميع الجهات")}

<div class="sheet">
  {section_title('1', 'الملخص التنفيذي المؤسسي')}
  <p class="lead">يقدّم هذا التقرير صورة موحّدة لأداء <b>{len(units)}</b> جهة داخل جامعة الزرقاء
    مقابل متطلبات {e(STANDARD_NAME)}، موزّعة على <b>{sum(u['standards_count'] for u in units)}</b>
    إسناد تدقيقي (بند × جهة). ويُستخدم لمقارنة الأداء وتحديد أولويات الدعم والمراجعة
    قبل التحقق الخارجي.</p>
  <div class="kpis">
    {kpi('نسبة الامتثال المؤسسية', f'{weighted}', 'gold', '%')}
    {kpi('الجهات المشمولة', str(len(units)), '')}
    {kpi('حالات عدم مطابقة', str(all_counts['غير مطابق'] + all_counts['no_evidence']), 'bad')}
    {kpi('جهات بلغت حدّ الجاهزية', str(len(ready)), 'ok')}
  </div>
  <div class="callout {'ok' if weighted >= 75 else 'warn' if weighted >= 50 else 'bad'}">
    <p><b>الخلاصة:</b> بلغ المتوسط المرجّح للامتثال على مستوى الجامعة <b>{weighted}%</b>
      بمستوى «{e(level)}». {len(ready)} جهة بلغت حدّ الجاهزية ({READY_PCT}% مع خلوّها من
      عدم المطابقة)، بينما تحتاج <b>{len(critical)}</b> جهة إلى تدخّل عاجل
      (دون 40% امتثال).</p>
  </div>
  <div class="grid-2">
    <div class="panel">
      <div class="panel-title">توزيع نتائج جميع الإسنادات</div>
      {donut_block(all_counts, sum(all_counts.values()), f"{weighted}%", "المتوسط المرجّح")}
    </div>
    <div class="panel">
      <div class="panel-title">الأداء حسب القطاع</div>
      {bar_rows(section_bars)}
    </div>
  </div>

  <div class="section page-break">
    {section_title('2', 'ترتيب الجهات حسب نسبة الامتثال')}
    <table>
      <thead><tr><th class="c" style="width:9mm">#</th><th>الجهة</th>
        <th class="c" style="width:26mm">القطاع</th><th class="c" style="width:14mm">البنود</th>
        <th class="c" style="width:14mm">مطابق</th><th class="c" style="width:14mm">ملاحظات</th>
        <th class="c" style="width:16mm">عدم مطابقة</th><th class="c" style="width:16mm">الامتثال</th>
        <th class="c" style="width:26mm">المستوى</th></tr></thead>
      <tbody>{''.join(rows)}</tbody>
    </table>
    <p class="tbl-caption">الترتيب تنازلي حسب نسبة الامتثال المرجّحة. «عدم مطابقة» يشمل
      البنود غير المطابقة والبنود التي لم تُرفع لها أدلة.</p>

    {section_title('3', 'تحليل الأداء حسب القطاع')}
    <table>
      <thead><tr><th>القطاع</th><th class="c" style="width:20mm">عدد الجهات</th>
        <th class="c" style="width:20mm">الإسنادات</th><th class="c" style="width:20mm">الامتثال</th>
        <th class="c" style="width:30mm">المستوى</th></tr></thead>
      <tbody>{''.join(section_rows)}</tbody>
    </table>
  </div>

  <div class="section page-break">
    {section_title('4', 'الجهات ذات الأولوية')}
    <h3>4.1 جهات تتطلب تدخلاً عاجلاً (أقل من 40%)</h3>
    {('<ul class="clean">' + ''.join(
        f'<li><b>{e(u["name"])}:</b> نسبة الامتثال {u["progress"]}% — '
        f'{u["counts"].get("غير مطابق",0) + u["counts"].get("no_evidence",0)} بنداً بحاجة إلى دليل أو معالجة.</li>'
        for u in critical) + '</ul>') if critical else
     '<p class="muted">لا توجد جهات دون حدّ 40% في هذه الدورة.</p>'}
    <h3>4.2 جهات بلغت حدّ الجاهزية</h3>
    {('<ul class="clean">' + ''.join(
        f'<li><b>{e(u["name"])}:</b> {u["progress"]}% — جاهزة للتحقق الخارجي.</li>'
        for u in ready) + '</ul>') if ready else
     '<p class="muted">لم تبلغ أي جهة حدّ الجاهزية بعد؛ يلزم إغلاق حالات عدم المطابقة أولاً.</p>'}

    {section_title('5', 'الخلاصة والتوصيات المؤسسية')}
    <ul class="clean">
      <li>إلزام الجهات دون 40% بخطة تصحيحية موثقة خلال 30 يوماً ومتابعة أسبوعية.</li>
      <li>توحيد سجل الأدلة على مستوى الجامعة وفق رموز البنود المعتمدة.</li>
      <li>إعادة تشغيل التقرير بعد إغلاق الإجراءات التصحيحية لمقارنة التقدّم.</li>
      <li>ربط نتائج الامتثال بمؤشرات الأداء السنوية لعمادة التطوير وضمان الجودة.</li>
    </ul>
  </div>

  {_render_institution_governance_section(data)}

  {signatures_block('جميع الجهات', '7')}
</div>
"""
    return _document(f"التقرير المؤسسي المجمّع — التدقيق الداخلي {STANDARD_NAME}", body)


def _render_unit_integration_section(data: dict) -> str:
    """قسم التكامل المؤسسي في تقرير الجهة: قرارات وملاحظات الإدارة، الوثائق، التدقيق، وCAPA."""
    standards = data.get("standards") or []
    docs = data.get("docs") or []
    findings = data.get("findings") or []
    capas = data.get("capas") or []

    fb_rows = []
    for s in standards:
        for f in (s.get("feedbacks") or []):
            fb_rows.append(
                f'<tr><td class="c"><b>{e(s.get("code"))}</b></td>'
                f'<td>{e(f.get("from") or "شعبة الأيزو")}</td>'
                f'<td class="c">{pill(f["correction"]) if f.get("correction") else "—"}</td>'
                f'<td>{e(f.get("message"))}</td>'
                f'<td class="c">{e(f.get("at"))}</td></tr>'
            )

    parts = []
    if fb_rows:
        parts.append(
            '<h3>قرارات وملاحظات شعبة الأيزو المعتمدة</h3>'
            '<table><thead><tr><th class="c" style="width:16mm">البند</th>'
            '<th style="width:30mm">المقيّم</th><th class="c" style="width:24mm">القرار</th>'
            '<th>الملاحظة / الحيثية</th><th class="c" style="width:28mm">التاريخ</th></tr></thead>'
            f'<tbody>{"".join(fb_rows)}</tbody></table>'
        )
    if capas:
        c_rows = [
            f'<tr><td class="c"><b>{e(c.get("ref"))}</b></td><td class="c">{e(c.get("clause"))}</td>'
            f'<td>{e(c.get("problem"))}</td>'
            f'<td class="small">{e(c.get("root_cause") or "—")}</td>'
            f'<td class="small">{e(c.get("corrective_action") or "—")}</td>'
            f'<td class="small">{e(c.get("effectiveness") or "—")}</td>'
            f'<td class="c">{e(c.get("due_date") or "—")}'
            f'{" <span class=tag>متأخر</span>" if c.get("overdue") else ""}</td>'
            f'<td class="c">{e(c.get("status"))}</td></tr>'
            for c in capas
        ]
        parts.append(
            '<h3>سجل حالات عدم المطابقة والإجراءات التصحيحية (NC / CAPA)</h3>'
            '<table><thead><tr><th class="c" style="width:20mm">المرجع</th><th class="c" style="width:14mm">البند</th>'
            '<th>الوصف</th><th>السبب الجذري</th><th>الإجراء التصحيحي</th><th>تحقق الفاعلية</th>'
            '<th class="c" style="width:20mm">الاستحقاق</th>'
            '<th class="c" style="width:18mm">الحالة</th></tr></thead>'
            f'<tbody>{"".join(c_rows)}</tbody></table>'
        )
    if findings:
        f_rows = [
            f'<tr><td class="c"><b>{e(f.get("clause"))}</b></td><td class="c">{e(f.get("finding_type"))}</td>'
            f'<td>{e(f.get("description"))}</td>'
            f'<td class="c code">{e(f.get("capa_ref") or "—")}</td>'
            f'<td class="c">{e(f.get("due_date") or "—")}</td>'
            f'<td class="c">{e(f.get("status"))}</td></tr>'
            for f in findings
        ]
        parts.append(
            '<h3>نتائج ومشاهدات التدقيق الداخلي / الخارجي</h3>'
            '<table><thead><tr><th class="c" style="width:16mm">البند</th><th class="c" style="width:22mm">النوع</th>'
            '<th>الوصف</th><th class="c" style="width:22mm">CAPA المرتبط</th>'
            '<th class="c" style="width:20mm">الاستحقاق</th>'
            '<th class="c" style="width:18mm">الحالة</th></tr></thead>'
            f'<tbody>{"".join(f_rows)}</tbody></table>'
        )
    if docs:
        d_rows = [
            f'<tr><td class="c"><b>{e(d.get("code"))}</b></td><td>{e(d.get("title"))}</td>'
            f'<td class="c">{e(d.get("doc_type"))}</td><td class="c">{e(d.get("version"))}</td>'
            f'<td class="c">{e(d.get("status"))}</td><td class="c">{e(d.get("next_review") or "—")}</td></tr>'
            for d in docs
        ]
        parts.append(
            '<h3>الوثائق والسياسات المضبوطة للجهة</h3>'
            '<table><thead><tr><th class="c" style="width:22mm">الرمز</th><th>العنوان</th>'
            '<th class="c" style="width:20mm">النوع</th><th class="c" style="width:16mm">الإصدار</th>'
            '<th class="c" style="width:22mm">الحالة</th><th class="c" style="width:22mm">المراجعة</th></tr></thead>'
            f'<tbody>{"".join(d_rows)}</tbody></table>'
        )

    if not parts:
        return ""
    return (
        '<div class="section page-break">'
        + section_title('8', 'سجل القرارات والتكامل المؤسسي (CAPA / التدقيق / الوثائق)')
        + "".join(parts)
        + '</div>'
    )


def _render_institution_governance_section(data: dict) -> str:
    """قسم التكامل المؤسسي الشامل في التقرير المجمّع للجامعة."""
    gov = data.get("governance") or {}
    if not gov:
        return ""
    recent = gov.get("recent_capas") or []
    rows = [
        f'<tr><td class="c"><b>{e(c.get("ref"))}</b></td><td>{e(c.get("unit_name"))}</td>'
        f'<td class="c">{e(c.get("clause"))}</td><td>{e(c.get("problem"))}</td>'
        f'<td class="small">{e(c.get("effectiveness") or "—")}</td>'
        f'<td class="c">{e(c.get("due_date") or "—")}'
        f'{" <span class=tag>متأخر</span>" if c.get("overdue") else ""}</td>'
        f'<td class="c">{e(c.get("status"))}</td></tr>'
        for c in recent
    ]
    tbl = (
        '<h3>أحدث سجلات عدم المطابقة والإجراءات التصحيحية (NC / CAPA)</h3>'
        '<table><thead><tr><th class="c" style="width:20mm">المرجع</th><th style="width:28mm">الجهة</th>'
        '<th class="c" style="width:12mm">البند</th><th>الوصف</th><th>تحقق الفاعلية</th>'
        '<th class="c" style="width:20mm">الاستحقاق</th><th class="c" style="width:16mm">الحالة</th></tr></thead>'
        f'<tbody>{"".join(rows)}</tbody></table>'
    ) if rows else '<p class="muted">لا توجد سجلات NC / CAPA مسجلة حالياً.</p>'

    return (
        '<div class="section page-break">'
        + section_title('6', 'تكامل أنظمة الجودة (ضبط الوثائق، التدقيق، NC / CAPA)')
        + '<div class="kpis">'
        + kpi('الوثائق المضبوطة', str(gov.get('docs_total', 0)), '', f"معتمدة: {gov.get('docs_approved', 0)}")
        + kpi('برامج التدقيق', str(gov.get('audits_total', 0)), '', f"المشاهدات: {gov.get('findings_total', 0)}")
        + kpi('إجراءات CAPA المفتوحة', str(gov.get('capas_open', 0)),
              'bad' if gov.get('capas_open', 0) else 'ok',
              f"متأخرة: {gov.get('capas_overdue', 0)}")
        + kpi('إجراءات CAPA المغلقة', str(gov.get('capas_closed', 0)), 'ok')
        + '</div>'
        + tbl
        + '</div>'
    )
