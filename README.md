# نظام التدقيق الداخلي — جامعة الزرقاء (ISO 21001:2025)

دليل تشغيل المشروع بعد فك الضغط.

## المتطلبات
- Python 3.11 أو أحدث
- Node.js 18 أو أحدث (لإعادة بناء الواجهة فقط)
- تم اختبار النظام على Windows

## 1) تشغيل النظام
```powershell
cd iso-audit-system\backend
pip install fastapi uvicorn sqlalchemy pydantic python-multipart pypdf python-docx
$env:PYTHONIOENCODING="utf-8"
python -m uvicorn main:app --host 127.0.0.1 --port 8100
```

ثم افتح المتصفح على: http://localhost:8100

## 2) الحسابات
كلمة المرور **موحّدة لجميع الحسابات**: `Zuj@Secure#2026`

| الحساب | المستخدم |
| :--- | :--- |
| شعبة الأيزو (مدير) | iso |
| كلية تكنولوجيا المعلومات | it |
| باقي الكليات والدوائر | انظر `seed.py` |

الشروط المطبّقة: 10 أحرف على الأقل، ولا تحتوي اسم المستخدم، وتجمع حروفًا
كبيرة وصغيرة وأرقامًا ورمزًا. يمكن لكل جهة تغيير كلمتها لاحقًا من شاشة
«كلمة المرور».

## 3) إعادة بناء الواجهة (اختياري)
ملفات الواجهة المبنية موجودة مسبقاً في `backend\static`، فلا حاجة لبناء الواجهة للتشغيل.
```powershell
cd iso-audit-system\frontend
npm install
npm run build
Copy-Item -Recurse -Force dist\* ..\backend\static\
```

## 4) محرك الذكاء الاصطناعي
يقرأ النظام مفتاح Gemini من `backend\.env`:
```
GEMINI_API_KEY=...
```
بدون مفتاح يعمل المحرك المحلي الاحتياطي (Keyword-based) تلقائياً.

## 5) المحتوى
- `backend\main.py` — الخادم ونقاط API
- `backend\audit_engine.py` — محرك التدقيق الذكي
- `backend\models.py` — نماذج قاعدة البيانات
- `backend\seed.py` — المعايير والجهات الافتراضية
- `backend\iso.db` — قاعدة البيانات (بياناتك الحالية)
- `backend\uploads\` — الملفات المرفوعة من الجهات
- `backend\templates\` — نماذج تقييم الامتحانات المعتمدة (ZU/QP45F005, ZU/QP45F006)
- `backend\static\` — الواجهة المبنية + كتاب الدليل
- `frontend\src\` — كود الواجهة (React + TypeScript)

## ملاحظة
تم استثناء `frontend\node_modules` من الأرشيف لتقليل الحجم؛ أعد توليده بـ `npm install` عند الحاجة لإعادة البناء.
