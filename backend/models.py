"""نموذج البيانات: جهات، معايير، رفع ملفات، تغذية راجعة، ضبط وثائق، تدقيق، CAPA، جلسات، سجل تدقيق."""
from datetime import datetime

from sqlalchemy import (Column, Integer, String, DateTime, ForeignKey,
                        Table, JSON, Float, Text)
from sqlalchemy.orm import relationship

from database import Base


class Unit(Base):
    __tablename__ = "units"
    id = Column(Integer, primary_key=True)
    name = Column(String, unique=True, index=True)      # كلية تكنولوجيا المعلومات
    username = Column(String, unique=True, index=True)  # لكل جهة مستخدم خاص
    password_hash = Column(String)
    section = Column(String, default="")                # كليات / مكتبة / مركز الحاسوب / ...
    role = Column(String, default="unit")               # unit | admin (شعبة الايزو)
    is_active = Column(Integer, default=1)              # 0 = معطّل (تبقى سجلاته)
    must_change_password = Column(Integer, default=0)   # إلزام تغيير كلمة المرور
    last_login_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    standards = relationship("Standard", secondary="unit_standards",
                             back_populates="units")
    submissions = relationship("Submission", back_populates="unit")


class Standard(Base):
    """معرّف/بند مصطلح لكل جهة — من كتاب التعليمات."""
    __tablename__ = "standards"
    id = Column(Integer, primary_key=True)
    code = Column(String, unique=True)          # عام-01, كليات-02, مكتبة-03, ...
    title = Column(String)                      # الهيكل التنظيمي
    section = Column(String)                    # مشترك / كليات / مكتبة / ...
    questions = Column(JSON, default=list)      # أسئلة التدقيق
    evidence = Column(String, default="")       # الأدلة المطلوبة (نص)
    keywords = Column(JSON, default=list)       # مفاهيم المحرك AI يفحصها
    approval_required = Column(Integer, default=0)  # هل يحتاج قرار اعتماد؟
    weight = Column(Float, default=1.0)         # وزن النسبة الإجمالية

    units = relationship("Unit", secondary="unit_standards",
                         back_populates="standards")


unit_standards = Table(
    "unit_standards", Base.metadata,
    Column("unit_id", ForeignKey("units.id", ondelete="CASCADE"), primary_key=True),
    Column("standard_id", ForeignKey("standards.id", ondelete="CASCADE"), primary_key=True),
)


class AuditCycle(Base):
    """دورة التدقيق السنوية (مرتين سنوياً: الدورة الأولى - الفصل الأول / الدورة الثانية - الفصل الثاني)."""
    __tablename__ = "audit_cycles"
    id = Column(Integer, primary_key=True)
    code = Column(String, unique=True, index=True)   # 2025-2026-C1 / 2025-2026-C2
    academic_year = Column(String, default="")       # 2025-2026
    cycle_no = Column(Integer, default=1)            # 1 | 2
    name = Column(String, nullable=False)            # الدورة الأولى (الفصل الأول) 2025-2026
    start_date = Column(String, default="")          # YYYY-MM-DD
    end_date = Column(String, default="")            # YYYY-MM-DD
    status = Column(String, default="مخططة")        # مخططة | نشطة | مغلقة
    is_current = Column(Integer, default=0)          # 1 = الدورة الافتراضية النشطة
    notes = Column(Text, default="")
    created_at = Column(DateTime, default=datetime.utcnow)


class Submission(Base):
    """كل رفع ملف لمعيّر — محفوظ تاريخية (مسار تدقيق: لا يُحذف نهائيًا).

    الحذف من واجهة الجهة حذف منطقي فقط (deleted_at)، ويبقى الملف والسجل
    للتقارير الرسمية وسجل التدقيق.
    """
    __tablename__ = "submissions"
    id = Column(Integer, primary_key=True)
    unit_id = Column(Integer, ForeignKey("units.id"), index=True)
    standard_id = Column(Integer, ForeignKey("standards.id"), index=True)
    cycle_id = Column(Integer, ForeignKey("audit_cycles.id"), index=True, nullable=True)
    filename = Column(String)                   # الاسم الأصلي للعرض
    filepath = Column(String)                   # اسم تخزين فريد على القرص
    file_sha256 = Column(String, index=True)    # بصمة المحتوى (منع إعادة رفع مرفوض)
    status = Column(String)     # حكم المحرك: مطابق | ملاحظات | غير مطابق | غير مقروء
    final_status = Column(String, nullable=True)  # حكم شعبة الإيزو (يعلوي)
    score = Column(Float, default=0)            # الدرجة المعتمدة (بشرية عند التعديل)
    engine_score = Column(Float, nullable=True)  # درجة المحرك الأصلية (لا تُطمس)
    reasons = Column(JSON, default=list)        # أسباب وحيثيات الحكم المعتمد
    engine_reasons = Column(JSON, default=list)  # أسباب المحرك الأصلية
    engine = Column(String, default="")         # gemini | local | manual
    engine_model = Column(String, default="")
    prompt_hash = Column(String, default="")
    deleted_at = Column(DateTime, nullable=True)
    deleted_by = Column(Integer, nullable=True)
    delete_reason = Column(String, default="")
    created_at = Column(DateTime, default=datetime.utcnow)

    unit = relationship("Unit", back_populates="submissions")
    standard = relationship("Standard")
    feedbacks = relationship("Feedback", back_populates="submission")


class Feedback(Base):
    """تغذية راجعة من شعبة الايزو (الادمن) على الحكم التسليم.
    correction = تعديل الحكم (ذاكرة التعلم)."""
    __tablename__ = "feedbacks"
    id = Column(Integer, primary_key=True)
    submission_id = Column(Integer, ForeignKey("submissions.id"), index=True)
    admin_id = Column(Integer, ForeignKey("units.id"))
    message = Column(Text)
    correction = Column(String, nullable=True)  # مطابق/ملاحظات/غير مطابق
    created_at = Column(DateTime, default=datetime.utcnow)

    submission = relationship("Submission", back_populates="feedbacks")


class Learning(Base):
    """ذاكرة التعلم لكل معيار — تتغير من تصحيحات شعبة الإيزو المتكررة."""
    __tablename__ = "learnings"
    id = Column(Integer, primary_key=True)
    standard_id = Column(Integer, ForeignKey("standards.id"),
                         unique=True, index=True)
    strictness = Column(Float, default=0.0)      # زيادة على عتبات القبول
    corrections_count = Column(Integer, default=0)
    admin_guidance = Column(JSON, default=list)  # سوابق وتوجيهات تقييم شعبة الأيزو
    updated_at = Column(DateTime, default=datetime.utcnow)


# ---------------- ضبط الوثائق (ISO 7.5) ----------------
class ControlledDocument(Base):
    """سجل رئيسي للوثائق الموثقة — مرتبط بالجهة بمعرّف لا باسم."""
    __tablename__ = "controlled_documents"
    id = Column(Integer, primary_key=True)
    code = Column(String, index=True)                # ZU-QP09 / ZU-WI-...
    title = Column(String, nullable=False)
    doc_type = Column(String, default="إجراء")      # سياسة/إجراء/تعليمة عمل/نموذج/سجل
    owner = Column(String, default="")               # نص عرض (اسم الجهة/القسم)
    unit_id = Column(Integer, ForeignKey("units.id"), index=True, nullable=True)
    version = Column(String, default="1.0")
    status = Column(String, default="معتمد")        # مسودة/معتمد/قيد المراجعة/ملغى
    approved_by = Column(String, default="")
    approved_at = Column(String, default="")         # YYYY-MM-DD
    next_review = Column(String, default="")         # YYYY-MM-DD
    notes = Column(Text, default="")
    filename = Column(String, default="")
    filepath = Column(String, default="")
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow)

    versions = relationship("DocumentVersion", back_populates="document",
                            cascade="all, delete-orphan")


class DocumentVersion(Base):
    """أرشيف إصدارات الوثيقة — لا يُحذف الملف القديم عند رفع إصدار جديد."""
    __tablename__ = "document_versions"
    id = Column(Integer, primary_key=True)
    document_id = Column(Integer, ForeignKey("controlled_documents.id"), index=True)
    version = Column(String, default="")
    filename = Column(String, default="")
    filepath = Column(String, default="")
    uploaded_by = Column(Integer, nullable=True)
    note = Column(String, default="")
    created_at = Column(DateTime, default=datetime.utcnow)

    document = relationship("ControlledDocument", back_populates="versions")


# ---------------- التدقيق الداخلي والخارجي (ISO 19011) ----------------
class AuditProgram(Base):
    """دورة/خطة تدقيق واحدة (داخلية أو خارجية) بسجل نتائج موحّد."""
    __tablename__ = "audit_programs"
    id = Column(Integer, primary_key=True)
    ref = Column(String, index=True)                 # IA-2026-01 / EA-2026-01
    cycle_id = Column(Integer, ForeignKey("audit_cycles.id"), index=True, nullable=True)
    audit_type = Column(String, default="داخلي")    # داخلي/خارجي
    scope = Column(String, default="")               # نطاق التدقيق
    standard_ref = Column(String, default="ISO 21001:2025")
    auditee = Column(String, default="")             # نص عرض للجهة المدققة
    auditee_unit_ids = Column(JSON, default=list)    # معرّفات الجهات (المرجع الحقيقي)
    auditors = Column(String, default="")            # الفريق/المدقق
    planned_date = Column(String, default="")        # YYYY-MM-DD
    status = Column(String, default="مخطط")         # مخطط/قيد التنفيذ/تقرير صادر/مغلق
    summary = Column(Text, default="")
    report_file = Column(String, default="")
    report_path = Column(String, default="")
    created_at = Column(DateTime, default=datetime.utcnow)

    findings = relationship("AuditFinding", back_populates="audit",
                            cascade="all, delete-orphan")


class AuditFinding(Base):
    """نتيجة تدقيق موحّدة: مطابقة / OFI / NC بسيطة / NC رئيسية."""
    __tablename__ = "audit_findings"
    id = Column(Integer, primary_key=True)
    audit_id = Column(Integer, ForeignKey("audit_programs.id"), index=True)
    clause = Column(String, default="")              # بند/معيار
    unit_id = Column(Integer, ForeignKey("units.id"), index=True, nullable=True)
    unit_name = Column(String, default="")           # نص عرض
    finding_type = Column(String, default="OFI")     # مطابقة/OFI/NC بسيطة/NC رئيسية
    description = Column(Text, default="")
    evidence = Column(Text, default="")
    owner = Column(String, default="")               # مسؤول المعالجة
    due_date = Column(String, default="")
    status = Column(String, default="مفتوح")        # مفتوح/مغلق/غير قابل للتطبيق
    capa_id = Column(Integer, ForeignKey("capas.id"), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    audit = relationship("AuditProgram", back_populates="findings")
    capa = relationship("Capa", back_populates="finding", uselist=False)


# ---------------- عدم المطابقة والإجراءات التصحيحية (ISO 10.2) ----------------
class Capa(Base):
    """سجل CAPA: احتواء، سبب جذري، إجراء، تحقق فاعلية، إغلاق."""
    __tablename__ = "capas"
    id = Column(Integer, primary_key=True)
    ref = Column(String, index=True)                 # CAPA-2026-001
    cycle_id = Column(Integer, ForeignKey("audit_cycles.id"), index=True, nullable=True)
    source = Column(String, default="تدقيق داخلي")  # تدقيق داخلي/خارجي/شكوى/مراجعة إدارة/عملية
    unit_id = Column(Integer, ForeignKey("units.id"), index=True, nullable=True)
    unit_name = Column(String, default="")           # نص عرض
    clause = Column(String, default="")
    nc_type = Column(String, default="NC بسيطة")    # NC بسيطة/NC رئيسية/OFI
    problem = Column(Text, default="")
    containment = Column(Text, default="")           # إجراء فوري/احتواء
    root_cause = Column(Text, default="")
    corrective_action = Column(Text, default="")
    owner = Column(String, default="")
    due_date = Column(String, default="")
    status = Column(String, default="مفتوح")        # مفتوح/تحليل/خطة/تنفيذ/تحقق فاعلية/مغلق
    evidence = Column(Text, default="")              # دليل التنفيذ
    effectiveness = Column(Text, default="")         # نتيجة تحقق الفاعلية
    verified_by = Column(Integer, nullable=True)
    verified_at = Column(String, default="")
    closed_by = Column(Integer, nullable=True)
    closed_at = Column(String, default="")
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow)

    finding = relationship("AuditFinding", back_populates="capa", uselist=False)


# ---------------- الأمن والحاكمية ----------------
class UserSession(Base):
    """جلسة قابلة للإلغاء — يُخزَّن هاش السر فقط، لا الرمز نفسه."""
    __tablename__ = "sessions"
    id = Column(String, primary_key=True)             # معرّف عشوائي
    unit_id = Column(Integer, ForeignKey("units.id"), index=True)
    token_hash = Column(String, index=True)           # sha256(secret)
    created_at = Column(DateTime, default=datetime.utcnow)
    expires_at = Column(DateTime, index=True)
    revoked_at = Column(DateTime, nullable=True)
    ip = Column(String, default="")
    user_agent = Column(String, default="")


class AuditLog(Base):
    """سجل تدقيق إداري: من فعل ماذا ومتى — لا يُحذف."""
    __tablename__ = "audit_log"
    id = Column(Integer, primary_key=True)
    at = Column(DateTime, default=datetime.utcnow, index=True)
    actor_id = Column(Integer, nullable=True, index=True)
    actor_name = Column(String, default="")
    action = Column(String, index=True)               # create/update/delete/login/...
    entity = Column(String, index=True)               # unit/submission/capa/...
    entity_id = Column(String, default="")
    detail = Column(Text, default="")                 # JSON موجز
    ip = Column(String, default="")
