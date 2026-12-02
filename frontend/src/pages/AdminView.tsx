import { useEffect, useState, useMemo } from 'react';
import { api, getToken, openAuthenticatedUrl } from '../api';
import type { AdminStandard, AuditCycleRow, AuditFinding, AuditLogRow, AuditProgram, CapaRecord, ControlledDoc, UnitDetail, UnitRow, UserRow } from '../types';

const SECTIONS = ['كليات', 'مكتبة', 'مركز الحاسوب', 'المركز الصحي',
  'القبول والتسجيل', 'دائرة اللوازم والمشتريات', 'عمادة البحث العلمي',
  'ديوان رئاسة الجامعة', 'الموارد البشرية', 'دائرة الخدمات',
  'مركز التعليم المستمر', 'الدراسات العليا'];

type AdminTab = 'units' | 'users' | 'standards' | 'docs' | 'audits' | 'capa' | 'auditlog';

export default function AdminView({
  tab,
  onTabChange,
  cycle,
  onManageCycles,
}: {
  tab: AdminTab;
  onTabChange: (t: AdminTab) => void;
  cycle?: AuditCycleRow | null;
  onManageCycles?: () => void;
}) {
  return (
    <main className="pad">
      {tab !== 'units' && (
        <div className="tabs" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button aria-pressed={false} onClick={() => onTabChange('units')}>🏠 الرئيسية / الجهات</button>
            <button aria-pressed={tab === 'docs'} onClick={() => onTabChange('docs')}>📁 ضبط الوثائق</button>
            <button aria-pressed={tab === 'audits'} onClick={() => onTabChange('audits')}>🔎 التدقيق (داخلي/خارجي)</button>
            <button aria-pressed={tab === 'capa'} onClick={() => onTabChange('capa')}>🛠️ NC / CAPA</button>
            <button aria-pressed={tab === 'users'} onClick={() => onTabChange('users')}>👥 المستخدمون</button>
            <button aria-pressed={tab === 'standards'} onClick={() => onTabChange('standards')}>⚙️ المعايير</button>
            <button aria-pressed={tab === 'auditlog'} onClick={() => onTabChange('auditlog')}>📜 سجل الأمان والنسخ</button>
          </div>
          <a href="/guide.html" target="_blank" rel="noopener noreferrer" className="btn-guide">
            📖 دليل التدقيق الداخلي (ISO 21001)
          </a>
        </div>
      )}
      {tab === 'units' ? <Units onTabChange={onTabChange} cycle={cycle} onManageCycles={onManageCycles} />
        : tab === 'docs' ? <DocumentsPanel />
        : tab === 'audits' ? <AuditsPanel />
        : tab === 'capa' ? <CapaPanel />
        : tab === 'users' ? <UsersManagement />
        : tab === 'auditlog' ? <AuditLogPanel />
        : <Standards />}
    </main>
  );
}

const PERF_BAR_GRADIENTS = [
  'linear-gradient(90deg, #0f4587, #1d6ec4)',
  'linear-gradient(90deg, #047857, #10b981)',
  'linear-gradient(90deg, #d97706, #f59e0b)',
  'linear-gradient(90deg, #6d28d9, #8b5cf6)',
  'linear-gradient(90deg, #0f766e, #14b8a6)',
  'linear-gradient(90deg, #0284c7, #38bdf8)',
];

/* ---------- لوحة الجهات (التصميم التنفيذي لوحدة التطوير وضمان الجودة) ---------- */
function Units({
  onTabChange,
  cycle,
  onManageCycles,
}: {
  onTabChange: (t: AdminTab) => void;
  cycle?: AuditCycleRow | null;
  onManageCycles?: () => void;
}) {
  const [rows, setRows] = useState<UnitRow[]>([]);
  const [docs, setDocs] = useState<ControlledDoc[]>([]);
  const [audits, setAudits] = useState<AuditProgram[]>([]);
  const [capas, setCapas] = useState<CapaRecord[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [form, setForm] = useState({ name: '', username: '', password: '', section: SECTIONS[0] });
  const [msg, setMsg] = useState('');

  // فلاتر وبحث وترتيب
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'faculties' | 'admin'>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'progress-desc' | 'progress-asc' | 'name' | 'standards'>('progress-desc');

  const cycleId = cycle?.id || null;
  const cycleQs = cycleId ? `?cycle_id=${cycleId}` : '';

  const load = () => {
    api<UnitRow[]>(`/admin/units${cycleQs}`).then(setRows).catch(() => {});
    api<ControlledDoc[]>('/admin/documents').then(setDocs).catch(() => {});
    api<AuditProgram[]>('/admin/audits').then(setAudits).catch(() => {});
    api<CapaRecord[]>('/admin/capas').then(setCapas).catch(() => {});
  };
  useEffect(() => {
    load();
    const onFocus = () => load();
    const onVis = () => { if (document.visibilityState === 'visible') load(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVis);
    const iv = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 15000);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(iv);
    };
  }, [cycleId]);

  const addUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      await api('/admin/units', { json: form });
      setForm({ name: '', username: '', password: '', section: SECTIONS[0] });
      await load();
      setMsg('✅ أُضيفت الجهة؛ سيربطها تلقائياً بالمعايير المشتركة + معايير قسمها');
    } catch (e: any) { setMsg(e.message || 'فشل'); }
  };

  // تطبيق البحث والتصفية
  const filteredRows = rows.filter((r) => {
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const matchName = r.name.toLowerCase().includes(q);
      const matchSec = (r.section || '').toLowerCase().includes(q);
      if (!matchName && !matchSec) return false;
    }

    const isFaculty = r.name.includes('كلية') || r.section === 'كليات';
    if (categoryFilter === 'faculties' && !isFaculty) return false;
    if (categoryFilter === 'admin' && isFaculty) return false;

    if (statusFilter !== 'all') {
      const count = r.counts[statusFilter] || 0;
      if (count === 0) return false;
    }

    return true;
  });

  // تطبيق الترتيب
  const sortedRows = [...filteredRows].sort((a, b) => {
    if (sortBy === 'progress-desc') return b.progress - a.progress;
    if (sortBy === 'progress-asc') return a.progress - b.progress;
    if (sortBy === 'name') return a.name.localeCompare(b.name, 'ar');
    if (sortBy === 'standards') return b.standards - a.standards;
    return 0;
  });

  // إحصائيات عامة للوحة التنفيذية
  const totalCount = rows.length;
  const facultiesCount = rows.filter((r) => r.name.includes('كلية') || r.section === 'كليات').length;
  const adminCount = totalCount - facultiesCount;
  const ncCount = rows.filter((r) => (r.counts['غير مطابق'] || 0) > 0).length;
  const notesCount = rows.filter((r) => (r.counts['ملاحظات'] || 0) > 0).length;
  const okCount = rows.filter((r) => (r.counts['مطابق'] || 0) > 0).length;
  const noEvidenceUnits = rows.filter((r) => (r.counts['no_evidence'] || 0) > 0).length;

  const overallAvgProgress = totalCount > 0
    ? Math.round(rows.reduce((acc, r) => acc + r.progress, 0) / totalCount)
    : 0;

  const avgProgress = sortedRows.length > 0
    ? (sortedRows.reduce((acc, r) => acc + r.progress, 0) / sortedRows.length).toFixed(1)
    : '0';

  // تجميع حالات المعايير عبر جميع الجهات للرسم الدائري (Donut)
  const statusTotals = useMemo(() => {
    const totals = { ok: 0, warn: 0, bad: 0, pending: 0, total: 0 };
    for (const r of rows) {
      const cOk = r.counts['مطابق'] || 0;
      const cWarn = r.counts['ملاحظات'] || 0;
      const cBad = r.counts['غير مطابق'] || 0;
      const cPend = (r.counts['no_evidence'] || 0) + (r.counts['غير مقروء'] || 0);
      totals.ok += cOk;
      totals.warn += cWarn;
      totals.bad += cBad;
      totals.pending += cPend;
    }
    totals.total = totals.ok + totals.warn + totals.bad + totals.pending;
    return totals;
  }, [rows]);

  const approvedDocsCount = docs.filter((d) => d.status === 'معتمدة' || d.status === 'معتمد').length;
  const openCapasCount = capas.filter((c) => c.status !== 'مغلق' && c.status !== 'مغلقة').length;

  // بيانات رسم الأعمدة + خط المستهدف (أعلى 6 جهات أو تصنيفات)
  const chartUnits = useMemo(() => {
    return [...rows]
      .sort((a, b) => b.progress - a.progress)
      .slice(0, 6);
  }, [rows]);

  const topPerformers = chartUnits;
  const topUnit = topPerformers[0];

  // مقاطع الرسم الدائري SVG
  const donutSegments = useMemo(() => {
    const total = statusTotals.total || 1;
    const items = [
      { key: 'مطابق', label: 'مطابق', count: statusTotals.ok, color: '#0f4587' },
      { key: 'ملاحظات', label: 'ملاحظات', count: statusTotals.warn, color: '#f59e0b' },
      { key: 'غير مطابق', label: 'غير مطابق', count: statusTotals.bad, color: '#dc2626' },
      { key: 'no_evidence', label: 'بانتظار أدلة', count: statusTotals.pending, color: '#7db7eb' },
    ];
    const r = 52;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    return items.map((it) => {
      const pct = statusTotals.total > 0 ? Math.round((it.count / total) * 100) : 0;
      const len = statusTotals.total > 0 ? (it.count / total) * circ : 0;
      const seg = { ...it, pct, dashArray: `${len} ${circ - len}`, dashOffset: -offset };
      offset += len;
      return seg;
    });
  }, [statusTotals]);

  const isFiltered = search.trim() !== '' || categoryFilter !== 'all' || statusFilter !== 'all' || sortBy !== 'progress-desc';

  const resetFilters = () => {
    setSearch('');
    setCategoryFilter('all');
    setStatusFilter('all');
    setSortBy('progress-desc');
  };

  const scrollToDirectory = (filterStatus?: string) => {
    if (filterStatus) setStatusFilter(filterStatus);
    const el = document.getElementById('units-directory');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const shortLabel = (name: string) => {
    const clean = name.replace(/^(كلية|دائرة|مركز|عمادة|ديوان)\s+/, '');
    return clean.length > 11 ? clean.slice(0, 10) + '…' : clean;
  };

  return (
    <div className="zu-dash">
      {/* ==================== الصف 1: بطاقات المؤشرات الأربع + البنر التعريفي ==================== */}
      <section className="dash-top-grid">
        {/* 1. إجمالي الجهات (خوخي) */}
        <div className="dash-kpi kpi-peach" onClick={() => { resetFilters(); scrollToDirectory(); }} title="عرض جميع الجهات">
          <div className="dash-kpi-icon" style={{ color: '#a1550b' }}>
            <svg width="32" height="32" fill="currentColor" viewBox="0 0 24 24">
              <path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/>
            </svg>
          </div>
          <div className="dash-kpi-val">{totalCount}</div>
          <div className="dash-kpi-label">الجهات والكليات</div>
          <div className="dash-kpi-trend muted">{facultiesCount} كلية · {adminCount} دائرة</div>
          <div className="dash-kpi-bar"><i style={{ width: '100%' }} /></div>
          <svg className="dash-kpi-watermark" width="38" height="38" fill="#a1550b" viewBox="0 0 24 24">
            <path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3z"/>
          </svg>
        </div>

        {/* 2. المعايير المطابقة (بنفسجي ناعم) */}
        <div className="dash-kpi kpi-purple" onClick={() => scrollToDirectory('مطابق')} title="تصفية حسب الجهات المطابقة">
          <div className="dash-kpi-icon" style={{ color: '#6d28d9' }}>
            <svg width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2.1" viewBox="0 0 24 24">
              <path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
            </svg>
          </div>
          <div className="dash-kpi-val">{statusTotals.ok}</div>
          <div className="dash-kpi-label">معيار مطابق</div>
          <div className="dash-kpi-trend up">▲ من أصل {statusTotals.total}</div>
          <div className="dash-kpi-bar">
            <i style={{ width: `${statusTotals.total ? Math.round((statusTotals.ok / statusTotals.total) * 100) : 0}%` }} />
          </div>
        </div>

        {/* 3. السياسات والوثائق المضبوطة (أخضر نعناعي) */}
        <div className="dash-kpi kpi-mint" onClick={() => onTabChange('docs')} title="الانتقال إلى ضبط الوثائق">
          <div className="dash-kpi-icon" style={{ color: '#047857' }}>
            <svg width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2.1" viewBox="0 0 24 24">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>
            </svg>
          </div>
          <div className="dash-kpi-val">{docs.length || audits.length}</div>
          <div className="dash-kpi-label">{docs.length > 0 ? 'وثيقة وسياسة مضبوطة' : 'برامج تدقيق مسجلة'}</div>
          <div className="dash-kpi-trend up">
            ▲ {docs.length > 0 ? `${approvedDocsCount} معتمدة` : `${okCount} جهة نشطة`}
          </div>
          <div className="dash-kpi-bar">
            <i style={{ width: `${docs.length ? Math.max(20, Math.round((approvedDocsCount / docs.length) * 100)) : 65}%` }} />
          </div>
        </div>

        {/* 4. نسبة الإنجاز الكلية (أزرق سماوي) */}
        <div className="dash-kpi kpi-sky" onClick={() => scrollToDirectory()} title="متوسط نسبة الإنجاز الكلية">
          <div className="dash-kpi-icon" style={{ color: '#1d4ed8' }}>
            <svg width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2.1" viewBox="0 0 24 24">
              <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/>
              <path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/>
              <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/>
              <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>
            </svg>
          </div>
          <div className="dash-kpi-val">{overallAvgProgress}%</div>
          <div className="dash-kpi-label">نسبة الإنجاز الكلية</div>
          <div className="dash-kpi-trend up">▲ ISO 21001:2025</div>
          <div className="dash-kpi-bar"><i style={{ width: `${overallAvgProgress}%` }} /></div>
        </div>

        {/* 5. البنر الرئيسي (أزرق كحلي متدرج) */}
        <div className="dash-hero-banner">
          <div className="dash-hero-text">
            <h2>وحدة التطوير وضمان الجودة</h2>
            <div className="dash-hero-en">Development and Quality Assurance Unit</div>
            <div className="dash-hero-sub">معاً ... لبناء جامعة أكثر تميزاً وابتكاراً</div>
          </div>
          <div className="dash-hero-art" aria-hidden="true">
            <svg viewBox="0 0 120 100" width="118" height="98" fill="none">
              <defs>
                <linearGradient id="heroBarGrad" x1="0" y1="1" x2="0" y2="0">
                  <stop offset="0%" stopColor="#1b6fc7" stopOpacity="0.35"/>
                  <stop offset="100%" stopColor="#60c5ff" stopOpacity="0.95"/>
                </linearGradient>
              </defs>
              <rect x="14" y="64" width="14" height="24" rx="3" fill="url(#heroBarGrad)"/>
              <rect x="34" y="52" width="14" height="36" rx="3" fill="url(#heroBarGrad)"/>
              <rect x="54" y="38" width="14" height="50" rx="3" fill="url(#heroBarGrad)"/>
              <rect x="74" y="24" width="14" height="64" rx="3" fill="url(#heroBarGrad)"/>
              <path d="M12 58 L38 42 L60 32 L92 10" stroke="#7dd3fc" strokeWidth="3.2" strokeLinecap="round"/>
              <path d="M80 10 L94 9 L91 23" stroke="#7dd3fc" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M8 90 Q60 76 112 90" stroke="#38bdf8" strokeOpacity="0.45" strokeWidth="2"/>
            </svg>
          </div>
        </div>
      </section>

      {/* ==================== الصف 2: حالة المعايير + مؤشرات الأداء الرئيسية + أداء الجهات ==================== */}
      <section className="dash-mid-grid">
        {/* 1. حالة المعايير (Donut Chart) */}
        <div className="dash-panel">
          <div className="dash-panel-head">
            <h3 className="dash-panel-title">
              <span className="dash-panel-icon">
                <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                  <polyline points="14 2 14 8 20 8"/>
                </svg>
              </span>
              حالة المعايير
            </h3>
            <span className="sm">{statusTotals.total} معيار</span>
          </div>

          <div className="zu-donut-body">
            <div className="zu-donut-legend">
              {donutSegments.map((seg) => (
                <button
                  type="button"
                  key={seg.key}
                  className={`zu-donut-row ${statusFilter === seg.key ? 'active' : ''}`}
                  onClick={() => {
                    const next = statusFilter === seg.key ? 'all' : seg.key;
                    setStatusFilter(next);
                    scrollToDirectory();
                  }}
                >
                  <span className="zu-donut-row-label">
                    <span className="zu-donut-dot" style={{ background: seg.color }} />
                    {seg.label}
                  </span>
                  <span className="zu-donut-pct">{seg.pct}%</span>
                </button>
              ))}
            </div>

            <div className="zu-donut-svg-box">
              <svg viewBox="0 0 140 140" width="152" height="152">
                <circle cx="70" cy="70" r="52" fill="none" stroke="#edf2f8" strokeWidth="18" />
                {statusTotals.total > 0 && donutSegments.map((seg) => (
                  <circle
                    key={seg.key}
                    cx="70"
                    cy="70"
                    r="52"
                    fill="none"
                    stroke={seg.color}
                    strokeWidth="18"
                    strokeDasharray={seg.dashArray}
                    strokeDashoffset={seg.dashOffset}
                    transform="rotate(-90 70 70)"
                  />
                ))}
                <text x="70" y="67" textAnchor="middle" fill="#0c2d59" fontSize="24" fontWeight="900" fontFamily="Cairo, sans-serif">
                  {statusTotals.total}
                </text>
                <text x="70" y="85" textAnchor="middle" fill="#5b6f82" fontSize="10.5" fontWeight="700" fontFamily="Cairo, sans-serif">
                  إجمالي المعايير
                </text>
              </svg>
            </div>
          </div>
        </div>

        {/* 2. مؤشرات الأداء الرئيسية (Bar + Target Line Chart) */}
        <div className="dash-panel">
          <div className="dash-panel-head">
            <h3 className="dash-panel-title">
              <span className="dash-panel-icon">
                <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                  <line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>
                </svg>
              </span>
              مؤشرات الأداء الرئيسية
            </h3>
            <span className="sm">أعلى {chartUnits.length} جهات إنجازاً</span>
          </div>

          <div className="zu-kpi-chart-legend">
            <span><i className="zu-legend-swatch" /> الإنجاز الفعلي</span>
            <span><i className="zu-legend-line" /> المستهدف (85%)</span>
          </div>

          <div style={{ flex: 1, display: 'flex', alignItems: 'center' }}>
            {chartUnits.length === 0 ? (
              <div className="sm" style={{ width: '100%', textAlign: 'center', padding: '24px 0' }}>لا توجد بيانات لعرضها بعد</div>
            ) : (
              <svg className="zu-bar-svg" viewBox="0 0 460 190">
                <defs>
                  <linearGradient id="zuBarBlue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#1b6fc7"/>
                    <stop offset="100%" stopColor="#0a3366"/>
                  </linearGradient>
                </defs>
                {[0, 20, 40, 60, 80, 100].map((v) => {
                  const y = 152 - (v * 1.24);
                  return (
                    <g key={v}>
                      <line x1="36" y1={y} x2="446" y2={y} stroke="#e6eef7" strokeWidth="1" />
                      <text x="30" y={y + 3.5} textAnchor="end" fill="#64748b" fontSize="9.5" fontWeight="700" fontFamily="Cairo, sans-serif">
                        {v}%
                      </text>
                    </g>
                  );
                })}
                {chartUnits.map((u, i) => {
                  const slot = 400 / Math.max(chartUnits.length, 1);
                  const cx = 46 + slot * i + slot / 2;
                  const barW = Math.min(34, slot * 0.52);
                  const h = Math.max(4, (Math.min(100, u.progress) / 100) * 124);
                  const y = 152 - h;
                  return (
                    <g key={u.id} style={{ cursor: 'pointer' }} onClick={() => setSel(u.id)}>
                      <title>{`${u.name}: ${u.progress}%`}</title>
                      <rect x={cx - barW / 2} y={y} width={barW} height={h} rx="4" fill="url(#zuBarBlue)" />
                      <text x={cx} y={y - 6} textAnchor="middle" fill="#0c2d59" fontSize="10.5" fontWeight="800" fontFamily="Cairo, sans-serif">
                        {u.progress}%
                      </text>
                      <text x={cx} y={170} textAnchor="middle" fill="#334155" fontSize="9.5" fontWeight="700" fontFamily="Cairo, sans-serif">
                        {shortLabel(u.name)}
                      </text>
                    </g>
                  );
                })}
                {/* خط المستهدف البرتقالي */}
                {chartUnits.length > 0 && (() => {
                  const slot = 400 / Math.max(chartUnits.length, 1);
                  const targetY = 152 - (85 * 1.24);
                  const pts = chartUnits.map((_, i) => `${46 + slot * i + slot / 2},${targetY}`).join(' ');
                  return (
                    <g>
                      <polyline fill="none" stroke="#f59e0b" strokeWidth="2.4" points={pts} />
                      {chartUnits.map((u, i) => (
                        <circle key={u.id} cx={46 + slot * i + slot / 2} cy={targetY} r="3.6" fill="#f59e0b" stroke="#fff" strokeWidth="1.2" />
                      ))}
                    </g>
                  );
                })()}
              </svg>
            )}
          </div>
        </div>

        {/* 3. أداء الجهات (Horizontal Multi-Color Progress Bars) */}
        <div className="dash-panel">
          <div className="dash-panel-head">
            <h3 className="dash-panel-title">
              <span className="dash-panel-icon">
                <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                  <path d="M3 3v18h18"/><rect x="7" y="10" width="3" height="7" rx="1"/><rect x="12" y="6" width="3" height="11" rx="1"/><rect x="17" y="13" width="3" height="4" rx="1"/>
                </svg>
              </span>
              أداء الجهات
            </h3>
            <span className="sm">انقر للتفاصيل</span>
          </div>

          <div className="zu-perf-list">
            {topPerformers.length === 0 ? (
              <div className="sm" style={{ textAlign: 'center', padding: '16px 0' }}>لا توجد جهات مسجلة بعد</div>
            ) : (
              topPerformers.map((u, i) => (
                <button
                  type="button"
                  key={u.id}
                  className="zu-perf-row"
                  onClick={() => setSel(u.id)}
                  title={`${u.name} — ${u.progress}%`}
                >
                  <span className="zu-perf-name">{u.name}</span>
                  <span className="zu-perf-track">
                    <span
                      className="zu-perf-fill"
                      style={{
                        width: `${Math.max(4, u.progress)}%`,
                        background: PERF_BAR_GRADIENTS[i % PERF_BAR_GRADIENTS.length],
                        display: 'block',
                      }}
                    />
                  </span>
                  <span className="zu-perf-pct">{u.progress}%</span>
                </button>
              ))
            )}
          </div>
        </div>
      </section>

      {/* ==================== الصف 3: التحديات والإجراءات + الخدمات والأنظمة + أهم الإنجازات ==================== */}
      <section className="dash-bottom-grid">
        {/* 1. التحديات والإجراءات */}
        <div className="dash-panel">
          <div className="dash-panel-head">
            <h3 className="dash-panel-title">
              <span className="dash-panel-icon" style={{ color: '#dc2626' }}>
                <svg width="18" height="18" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/>
                </svg>
              </span>
              التحديات والإجراءات
            </h3>
          </div>

          <div className="zu-challenge-list">
            {ncCount > 0 && (
              <div className="zu-challenge-item">
                <span className="zu-challenge-dot bad">!</span>
                <span>معالجة حالات عدم المطابقة ({ncCount} جهة)</span>
              </div>
            )}
            {notesCount > 0 && (
              <div className="zu-challenge-item">
                <span className="zu-challenge-dot warn">⏱</span>
                <span>متابعة الملاحظات التطويرية ({notesCount} جهة)</span>
              </div>
            )}
            {noEvidenceUnits > 0 && (
              <div className="zu-challenge-item">
                <span className="zu-challenge-dot info">←</span>
                <span>استكمال رفع الأدلة المطلوبة ({noEvidenceUnits} جهة)</span>
              </div>
            )}
            {openCapasCount > 0 && (
              <div className="zu-challenge-item">
                <span className="zu-challenge-dot warn">⚙</span>
                <span>إغلاق إجراءات CAPA المفتوحة ({openCapasCount} إجراء)</span>
              </div>
            )}
            {ncCount === 0 && notesCount === 0 && noEvidenceUnits === 0 && openCapasCount === 0 && (
              <div className="zu-challenge-item">
                <span className="zu-challenge-dot ok">✓</span>
                <span>لا توجد تحديات حرجة حالياً — جميع الجهات مستقرة</span>
              </div>
            )}
          </div>

          <button
            type="button"
            className="zu-details-btn"
            onClick={() => scrollToDirectory(ncCount > 0 ? 'غير مطابق' : notesCount > 0 ? 'ملاحظات' : 'all')}
          >
            عرض التفاصيل ←
          </button>
        </div>

        {/* 2. الخدمات والأنظمة الرئيسية */}
        <div className="dash-panel">
          <div className="dash-panel-head">
            <h3 className="dash-panel-title">
              <span className="dash-panel-icon">
                <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                  <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
                  <rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>
                </svg>
              </span>
              الخدمات والأنظمة الرئيسية
            </h3>
          </div>

          <div className="zu-services-grid">
            <button type="button" className="zu-service-tile" onClick={() => onTabChange('docs')}>
              <span className="zu-service-icon" style={{ color: '#1a6ec4' }}>
                <svg width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>
                </svg>
              </span>
              <span>ضبط الوثائق</span>
            </button>

            <button type="button" className="zu-service-tile" onClick={() => onTabChange('audits')}>
              <span className="zu-service-icon" style={{ color: '#b45309' }}>
                <svg width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
              </span>
              <span>التدقيق الداخلي</span>
            </button>

            <button type="button" className="zu-service-tile" onClick={() => onTabChange('capa')}>
              <span className="zu-service-icon" style={{ color: '#0f766e' }}>
                <svg width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                </svg>
              </span>
              <span>NC / CAPA</span>
            </button>

            <button type="button" className="zu-service-tile" onClick={() => onTabChange('standards')}>
              <span className="zu-service-icon" style={{ color: '#6d28d9' }}>
                <svg width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
                </svg>
              </span>
              <span>المعايير</span>
            </button>

            <button type="button" className="zu-service-tile" onClick={() => onTabChange('users')}>
              <span className="zu-service-icon" style={{ color: '#0284c7' }}>
                <svg width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
                  <path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>
                </svg>
              </span>
              <span>المستخدمون</span>
            </button>
          </div>
        </div>

        {/* 3. أهم الإنجازات */}
        <div className="dash-panel">
          <div className="dash-panel-head">
            <h3 className="dash-panel-title">
              <span className="dash-panel-icon" style={{ color: '#1a6ec4' }}>
                <svg width="18" height="18" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
                </svg>
              </span>
              أهم الإنجازات
            </h3>
          </div>

          <div className="zu-achieve-list">
            <div className="zu-achieve-item">
              <span className="zu-achieve-check">✓</span>
              <span>
                {topUnit
                  ? `تصدّر ${topUnit.name} بنسبة إنجاز ${topUnit.progress}%`
                  : 'تفعيل منظومة التدقيق الداخلي ISO 21001:2025'}
              </span>
            </div>
            <div className="zu-achieve-item">
              <span className="zu-achieve-check">✓</span>
              <span>تحقيق المطابقة في {statusTotals.ok} معياراً عبر {okCount} جهة</span>
            </div>
            <div className="zu-achieve-item">
              <span className="zu-achieve-check">✓</span>
              <span>شمول {facultiesCount} كلية أكاديمية و{adminCount} دائرة ومركز إداري</span>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== الصف 4: دليل الجهات التفصيلي والبحث والفرز ==================== */}
      <section className="card" id="units-directory" style={{ marginTop: 0 }}>
        <div className="card-head">
          <div>
            <h3>
              📋 دليل الجهات والكليات ونسب التقدم
              {cycle && (
                <span className="cycle-pill-inline" style={{ marginRight: 10 }}>
                  🗓️ {cycle.name} ({cycle.code})
                </span>
              )}
            </h3>
            <p className="sm" style={{ margin: '2px 0 0' }}>
              عرض ومتابعة حالة امتثال جميع الكليات والدوائر الإدارية وتصدير تقارير التدقيق الرسمية للدورة المختارة
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {onManageCycles && (
              <button
                type="button"
                className="btn-guide-outline"
                onClick={onManageCycles}
                title="إدارة دورات التدقيق السنوية (الدورة الأولى / الدورة الثانية)"
              >
                🗓️ دورات التدقيق
              </button>
            )}
            <button
              type="button"
              className="btn-guide-outline"
              onClick={load}
              title="مزامنة وتحديث كافة البيانات الآن"
            >
              🔄 تحديث البيانات
            </button>
            <a href="/guide.html" target="_blank" rel="noopener noreferrer" className="btn-guide-outline">
              📖 دليل التدقيق (ISO 21001)
            </a>
            <button
              className="btn-guide-outline"
              onClick={() => onTabChange('users')}
            >
              👥 إدارة المستخدمين ←
            </button>
          </div>
        </div>

        {/* لوحة البحث والفرز والترتيب */}
        <div className="filter-panel">
          <div className="filter-row">
            <div style={{ flex: '1.2', minWidth: '220px' }}>
              <input
                type="text"
                className="filter-input"
                placeholder="🔍 بحث باسم الجهة أو الكلية..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <div className="filter-tabs">
              <button
                type="button"
                className={`filter-tab ${categoryFilter === 'all' ? 'active' : ''}`}
                onClick={() => setCategoryFilter('all')}
              >
                الكل ({totalCount})
              </button>
              <button
                type="button"
                className={`filter-tab ${categoryFilter === 'faculties' ? 'active' : ''}`}
                onClick={() => setCategoryFilter('faculties')}
              >
                🏛️ الكليات ({facultiesCount})
              </button>
              <button
                type="button"
                className={`filter-tab ${categoryFilter === 'admin' ? 'active' : ''}`}
                onClick={() => setCategoryFilter('admin')}
              >
                🏢 المراكز والدوائر ({adminCount})
              </button>
            </div>

            <div>
              <select
                className="filter-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                title="تصفية حسب حالة المعايير"
              >
                <option value="all">🔍 جميع الحالات</option>
                <option value="غير مطابق">✕ جهات بها "غير مطابق" ({ncCount})</option>
                <option value="ملاحظات">⚠️ جهات بها "ملاحظات" ({notesCount})</option>
                <option value="مطابق">✓ جهات بها "مطابق" ({okCount})</option>
                <option value="no_evidence">📁 جهات بانتظار أدلة</option>
              </select>
            </div>

            <div>
              <select
                className="filter-select"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                title="ترتيب النتائج"
              >
                <option value="progress-desc">📊 نسبة الإنجاز: الأعلى أولاً ↓</option>
                <option value="progress-asc">📊 نسبة الإنجاز: الأقل أولاً ↑</option>
                <option value="name">🔤 الترتيب الأبجدي (أ - ي)</option>
                <option value="standards">📋 الأكثر بعدد المعايير</option>
              </select>
            </div>

            {isFiltered && (
              <button
                type="button"
                className="mini red"
                onClick={resetFilters}
                title="إعادة ضبط جميع خيارات البحث والفرز"
              >
                ↺ إعادة ضبط
              </button>
            )}
          </div>

          <div className="filter-summary">
            <div className="filter-pills">
              <span>تصفية سريعة بالحالات:</span>
              <span
                className={`filter-pill ${statusFilter === 'all' ? 'active' : ''}`}
                onClick={() => setStatusFilter('all')}
              >
                الكل ({totalCount})
              </span>
              <span
                className={`filter-pill ${statusFilter === 'غير مطابق' ? 'active' : ''}`}
                onClick={() => setStatusFilter(statusFilter === 'غير مطابق' ? 'all' : 'غير مطابق')}
                style={{ color: statusFilter === 'غير مطابق' ? '#fff' : '#b91c1c' }}
              >
                ✕ غير مطابق ({ncCount})
              </span>
              <span
                className={`filter-pill ${statusFilter === 'ملاحظات' ? 'active' : ''}`}
                onClick={() => setStatusFilter(statusFilter === 'ملاحظات' ? 'all' : 'ملاحظات')}
                style={{ color: statusFilter === 'ملاحظات' ? '#fff' : '#b45309' }}
              >
                ⚠️ ملاحظات ({notesCount})
              </span>
              <span
                className={`filter-pill ${statusFilter === 'مطابق' ? 'active' : ''}`}
                onClick={() => setStatusFilter(statusFilter === 'مطابق' ? 'all' : 'مطابق')}
                style={{ color: statusFilter === 'مطابق' ? '#fff' : '#15803d' }}
              >
                ✓ مطابق ({okCount})
              </span>
            </div>

            <div>
              <b>المعروض:</b> {sortedRows.length} من أصل {totalCount} جهة · <b>متوسط الإنجاز:</b> {avgProgress}%
            </div>
          </div>
        </div>

        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th style={{ width: '40px', textAlign: 'center' }}>#</th>
                <th style={{ cursor: 'pointer' }} onClick={() => setSortBy(sortBy === 'name' ? 'progress-desc' : 'name')}>
                  الجهة {sortBy === 'name' ? '▲' : ''}
                </th>
                <th style={{ width: '75px', textAlign: 'center' }}>المعايير</th>
                <th
                  style={{ cursor: 'pointer', minWidth: '150px' }}
                  onClick={() => setSortBy(sortBy === 'progress-desc' ? 'progress-asc' : 'progress-desc')}
                  title="اضغط للترتيب حسب نسبة الإنجاز"
                >
                  الإنجاز {sortBy === 'progress-desc' ? '↓' : sortBy === 'progress-asc' ? '↑' : ''}
                </th>
                <th>حالات المعايير</th>
                <th style={{ width: '260px' }}>إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '30px', color: '#888' }}>
                    🔍 لا توجد نتائج مطابقة لخيارات البحث والفرز المحددة.
                    <br />
                    <button className="mini" onClick={resetFilters} style={{ marginTop: '8px' }}>
                      إلغاء الفلاتر وعرض الجميع
                    </button>
                  </td>
                </tr>
              ) : (
                sortedRows.map((r, idx) => (
                  <tr key={r.id}>
                    <td style={{ textAlign: 'center', color: '#888', fontSize: '.8rem' }}>{idx + 1}</td>
                    <td>
                      <b>{r.name}</b>
                      <span className="sm" style={{ display: 'block', color: '#666', marginTop: '2px' }}>
                        {r.name.includes('كلية') ? '🏛️ كلية أكاديمية' : '🏢 دائرة / مركز إداري'}
                      </span>
                    </td>
                    <td className="num" style={{ textAlign: 'center', fontWeight: 600 }}>{r.standards}</td>
                    <td>
                      <div className="bar"><i style={{ width: `${r.progress}%` }} /></div>
                      <small style={{ fontWeight: 700 }}>{r.progress}%</small>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                        {(['مطابق', 'ملاحظات', 'غير مطابق', 'غير مقروء', 'no_evidence'] as const).map((k) =>
                          r.counts[k] ? (
                            <span
                              key={k}
                              className={`chip ${ck(k)}`}
                              style={{ cursor: 'pointer' }}
                              onClick={() => setStatusFilter(statusFilter === k ? 'all' : k)}
                              title={`تصفية سريعة حسب: ${chipLabel(k)}`}
                            >
                              {chipLabel(k)} {r.counts[k]}
                            </span>
                          ) : null
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="units-actions-cell">
                        <button className="mini primary" onClick={() => setSel(r.id)} title="عرض المعايير والتسليمات والتعديل">
                          تفاصيل ومتابعة
                        </button>
                        <button
                          className="mini"
                          onClick={() => void openAuthenticatedUrl(`/api/admin/report/${r.id}${cycleQs}`)}
                          title="تقرير التدقيق الرسمي (HTML)"
                        >
                          تقرير
                        </button>
                        <button
                          className="mini"
                          onClick={() => void openAuthenticatedUrl(`/api/admin/report/${r.id}/pdf${cycleQs}`, true)}
                          title="تنزيل نسخة PDF معتمدة (A4)"
                        >
                          PDF
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ==================== تقارير القيادة المؤسسية + إضافة جهة جديدة ==================== */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '14px' }}>
        <section className="card" style={{ marginTop: 0 }}>
          <div className="card-head">
            <h3>📊 تقارير القيادة المؤسسية</h3>
          </div>
          <p className="sm" style={{ marginBottom: '12px', color: 'var(--muted)' }}>
            تقرير مجمّع لكل الجهات في الدورة المختارة: مقارنة الأداء، توزيع الامتثال، أولويات المعالجة، وتصدير A4 احترافي (PDF).
          </p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button className="primary"
              onClick={() => void openAuthenticatedUrl(`/api/admin/report-institution${cycleQs}`)}>
              عرض التقرير المؤسسي (HTML)
            </button>
            <button className="btn-guide-outline"
              onClick={() => void openAuthenticatedUrl(`/api/admin/report-institution/pdf${cycleQs}`, true)}>
              تنزيل التقرير المؤسسي (PDF)
            </button>
          </div>
        </section>

        <section className="card" style={{ marginTop: 0 }}>
          <div className="card-head">
            <h3>➕ إضافة جهة جديدة</h3>
          </div>
          <form className="row-form" onSubmit={addUnit}>
            <input placeholder="اسم الجهة (مثال: كلية التمريض)" value={form.name}
              required onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input placeholder="اسم المستخدم" value={form.username} required
              onChange={(e) => setForm({ ...form, username: e.target.value })} />
            <input placeholder="كلمة المرور" value={form.password} required
              onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <select value={form.section}
              onChange={(e) => setForm({ ...form, section: e.target.value })}>
              {SECTIONS.map((s) => <option key={s}>{s}</option>)}
            </select>
            <button className="primary">إضافة</button>
          </form>
          {msg && <p className="sub">{msg}</p>}
        </section>
      </div>

      {sel !== null && (
        <UnitDetailModal uid={sel} cycle={cycle} onClose={() => { setSel(null); load(); }} onMutated={load} />
      )}
    </div>
  );
}

function chipLabel(k: string) {
  return k === 'مطابق' ? 'مطابق' : k === 'ملاحظات' ? 'ملاحظات'
    : k === 'غير مطابق' ? 'غير مطابق' : k === 'غير مقروء' ? 'يدوي' : 'فاقد';
}
function ck(k: string) {
  return k === 'مطابق' ? 'ok' : k === 'ملاحظات' ? 'warn'
    : k === 'غير مطابق' ? 'bad' : k === 'غير مقروء' ? 'scan' : 'none';
}

function StructuredAuditRationales({ reasons }: { reasons: string[] }) {
  const p = useMemo(() => parseReasons(reasons || []), [reasons]);
  const hasStructured = Boolean(p.verdict || p.evidence || p.gaps || p.car || p.note);
  if (!hasStructured) return null;

  return (
    <div className="followup-rationale-grid">
      {p.verdict && (
        <div className="followup-rationale-box verdict full">
          <div className="followup-rationale-label">⚖️ حكم التدقيق</div>
          <div>{p.verdict}</div>
        </div>
      )}
      {p.evidence && (
        <div className="followup-rationale-box evidence">
          <div className="followup-rationale-label">✅ الأدلة الموضوعية المتحققة</div>
          <div>{p.evidence}</div>
        </div>
      )}
      {p.gaps && (
        <div className="followup-rationale-box gaps">
          <div className="followup-rationale-label">⚠️ حالات عدم المطابقة والفجوات</div>
          <div>{p.gaps}</div>
        </div>
      )}
      {p.car && (
        <div className="followup-rationale-box car full">
          <div className="followup-rationale-label">🛠️ الإجراء التصحيحي المطلوب (CAR)</div>
          <div>{p.car}</div>
        </div>
      )}
      {p.note && (
        <div className="followup-rationale-box note full">
          <div className="followup-rationale-label">📌 ملاحظة المدقق</div>
          <div style={{ whiteSpace: 'pre-line' }}>{p.note}</div>
        </div>
      )}
    </div>
  );
}

type FollowupStatusFilter = 'ALL' | 'مطابق' | 'ملاحظات' | 'غير مطابق' | 'غير مقروء' | 'NONE';

function UnitDetailModal({
  uid,
  cycle,
  onClose,
  onMutated,
}: {
  uid: number;
  cycle?: AuditCycleRow | null;
  onClose: () => void;
  onMutated?: () => void;
}) {
  const [d, setD] = useState<UnitDetail | null>(null);
  const [selectedStdId, setSelectedStdId] = useState<number | null>(null);
  const [openSubId, setOpenSubId] = useState<number | null>(null);
  const [showAllHistory, setShowAllHistory] = useState<Record<number, boolean>>({});
  const [stdSearch, setStdSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<FollowupStatusFilter>('ALL');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const cycleQs = cycle?.id ? `?cycle_id=${cycle.id}` : '';
  useEffect(() => {
    api<UnitDetail>(`/admin/unit/${uid}${cycleQs}`)
      .then((res) => {
        setD(res);
        if (res.standards.length > 0) {
          setSelectedStdId((prev) =>
            prev && res.standards.some((s) => s.id === prev) ? prev : res.standards[0].id
          );
        }
      })
      .catch(() => {});
  }, [uid, cycle?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const showNotice = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((curr) => (curr?.text === text ? null : curr));
    }, 4500);
  };

  const sendFbk = async (subId: number, message: string, correction: string) => {
    const cleanMsg = message.trim();
    const cleanCorr = correction.trim();
    if (!cleanMsg && !cleanCorr) return;
    try {
      await api('/admin/feedback', {
        json: {
          submission_id: subId,
          message: cleanMsg || `اعتماد القرار: ${cleanCorr}`,
          correction: cleanCorr,
        },
      });
      const fresh = await api<UnitDetail>(`/admin/unit/${uid}${cycleQs}`);
      setD(fresh);
      onMutated?.();
      showNotice('ok', `✅ تم حفظ القرار والملاحظة (${cleanCorr || 'ملاحظة'}) وتحديث مؤشر الامتثال.`);
    } catch (e: any) {
      showNotice('err', '❌ تعذر الإرسال: ' + (e.message || e));
    }
  };

  const saveEvaluation = async (
    subId: number,
    status: string,
    score: number,
    evaluation: string,
    reasons?: string[]
  ) => {
    try {
      await api('/admin/evaluation', {
        json: {
          submission_id: subId,
          status,
          score,
          evaluation,
          reasons,
        },
      });
      const fresh = await api<UnitDetail>(`/admin/unit/${uid}${cycleQs}`);
      setD(fresh);
      onMutated?.();
      showNotice('ok', '✅ تم حفظ حكم وحيثيات التقييم بنجاح وتحديث السجلات وذاكرة التعلم.');
    } catch (e: any) {
      showNotice('err', '❌ تعذر حفظ التقييم: ' + (e.message || e));
    }
  };

  const counts = useMemo(() => {
    const c = { all: 0, ok: 0, warn: 0, bad: 0, scan: 0, none: 0 };
    if (!d) return c;
    c.all = d.standards.length;
    for (const s of d.standards) {
      if (s.status === 'مطابق') c.ok++;
      else if (s.status === 'ملاحظات') c.warn++;
      else if (s.status === 'غير مطابق') c.bad++;
      else if (s.status === 'غير مقروء') c.scan++;
      else c.none++;
    }
    return c;
  }, [d]);

  const filteredStandards = useMemo(() => {
    if (!d) return [];
    return d.standards.filter((s) => {
      if (statusFilter === 'NONE' && s.status) return false;
      if (statusFilter !== 'ALL' && statusFilter !== 'NONE' && s.status !== statusFilter) {
        return false;
      }
      if (stdSearch.trim()) {
        const q = stdSearch.trim().toLowerCase();
        const inCode = s.code.toLowerCase().includes(q);
        const inTitle = s.title.toLowerCase().includes(q);
        const inEv = (s.evidence || '').toLowerCase().includes(q);
        const inFiles = s.history.some((h) => h.file.toLowerCase().includes(q));
        if (!inCode && !inTitle && !inEv && !inFiles) return false;
      }
      return true;
    });
  }, [d, statusFilter, stdSearch]);

  const activeStd = useMemo(() => {
    if (!d || d.standards.length === 0) return null;
    const inFiltered = filteredStandards.find((s) => s.id === selectedStdId);
    if (inFiltered) return inFiltered;
    if (filteredStandards.length > 0) return filteredStandards[0];
    return d.standards.find((s) => s.id === selectedStdId) || d.standards[0];
  }, [d, filteredStandards, selectedStdId]);

  const activeIndex = useMemo(() => {
    if (!activeStd || filteredStandards.length === 0) return -1;
    return filteredStandards.findIndex((s) => s.id === activeStd.id);
  }, [activeStd, filteredStandards]);

  if (!d) {
    return (
      <div className="modal" role="dialog" aria-modal="true">
        <div className="box">جاري تحميل ملف التدقيق والبنود...</div>
      </div>
    );
  }

  const renderSubmissionCard = (h: UnitDetail['standards'][number]['history'][number], isLatest: boolean) => {
    const isEditorOpen = openSubId === h.id;
    return (
      <div
        key={h.id}
        className={`followup-sub-card ${isLatest ? 'latest' : ''}`}
        style={h.deleted ? { opacity: 0.72, background: '#fff5f5', borderColor: '#fecaca' } : undefined}
      >
        <div className="followup-sub-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              style={{
                background: isLatest ? '#e0f2fe' : '#f1f5f9',
                color: isLatest ? '#0369a1' : '#475569',
                fontWeight: 800,
                fontSize: '0.75rem',
                padding: '3px 9px',
                borderRadius: 999,
              }}
            >
              {isLatest ? '📌 أحدث دليل مرفوع' : '🕓 نسخة سابقة'}
            </span>
            <b style={{ color: '#0f172a', fontSize: '0.94rem' }}>📄 {h.file}</b>
            <span className="sm">· {new Date(h.at).toLocaleString('ar')}</span>
            {h.deleted && (
              <span className="chip bad" title={h.delete_reason || 'أُلغي من الجهة'}>
                🗃️ مؤرشف / ملغى
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              className="score-pill"
              style={{
                background: '#f1f5f9',
                color: '#0f3b70',
                padding: '4px 10px',
                borderRadius: 999,
                fontWeight: 800,
                fontSize: '0.8rem',
              }}
            >
              الدرجة: {h.score}%
            </span>
            {h.status && (
              <span className={`chip ${statusKey2(h.status)}`}>{chipLabel(h.status)}</span>
            )}
            {h.engine_status && (
              <span
                className="chip scan"
                title="التقييم الأولي قبل تدخّل واعتماد شعبة الإيزو"
              >
                🤖 التقييم الأولي: {chipLabel(h.engine_status)}
                {h.engine_score != null ? ` (${h.engine_score}%)` : ''}
              </span>
            )}
            <button
              type="button"
              className="mini primary"
              onClick={() => void openAuthenticatedUrl(`/api/submission/${h.id}/download`)}
              title="فتح أو تحميل الدليل المرفوع لمعاينته"
            >
              📥 معاينة الملف
            </button>
            <button
              type="button"
              className="mini"
              onClick={() => setOpenSubId(isEditorOpen ? null : h.id)}
              style={{
                background: isEditorOpen ? '#fee2e2' : '#fef9c3',
                borderColor: isEditorOpen ? '#fca5a5' : '#facc15',
                color: isEditorOpen ? '#991b1b' : '#854d0e',
                fontWeight: 800,
              }}
            >
              {isEditorOpen ? 'إغلاق المحرر ✕' : '✏️ تعديل التقييم والحكم'}
            </button>
          </div>
        </div>

        {h.reasons && h.reasons.length > 0 && !isEditorOpen && (
          <StructuredAuditRationales reasons={h.reasons} />
        )}

        {h.feedbacks && h.feedbacks.length > 0 && (
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {h.feedbacks.map((f, i) => (
              <div
                key={i}
                style={{
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: 9,
                  padding: '8px 12px',
                  fontSize: '0.83rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <span>
                  💬 <b>قرار شعبة الأيزو ({f.from}):</b> {f.message}
                </span>
                {f.correction && (
                  <span className={`chip ${statusKey2(f.correction)}`}>
                    ⚖️ تعديل الحكم → {f.correction}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        <EvaluationEditor
          sub={h}
          isOpen={isEditorOpen}
          onToggleOpen={(open) => setOpenSubId(open ? h.id : null)}
          onSave={(status, score, evalText, reasons) => {
            void saveEvaluation(h.id, status, score, evalText, reasons);
            setOpenSubId(null);
          }}
          onQuickFeedback={(msg, corr) => {
            void sendFbk(h.id, msg, corr);
          }}
        />
      </div>
    );
  };

  return (
    <div
      className="modal"
      role="dialog"
      aria-modal="true"
      aria-label={d.unit.name}
      onClick={onClose}
    >
      <div className="box followup-box" onClick={(e) => e.stopPropagation()}>
        {/* الشريط العلوي الرسمي للجهة */}
        <header className="followup-top">
          <div className="followup-title-group">
            <div className="followup-title-row">
              <h3>🔍 تفاصيل ومتابعة التدقيق: {d.unit.name}</h3>
              {d.unit.section && (
                <span
                  style={{
                    background: 'rgba(255,255,255,0.16)',
                    padding: '2px 10px',
                    borderRadius: 999,
                    fontSize: '0.78rem',
                    fontWeight: 700,
                  }}
                >
                  {d.unit.section}
                </span>
              )}
              {(d.cycle || cycle) && (
                <span
                  style={{
                    background: 'rgba(232, 242, 255, 0.95)',
                    color: '#0f3b70',
                    padding: '2px 11px',
                    borderRadius: 999,
                    fontSize: '0.78rem',
                    fontWeight: 800,
                  }}
                >
                  🗓️ {(d.cycle || cycle)?.name} ({(d.cycle || cycle)?.code})
                </span>
              )}
            </div>
            <div className="followup-sub">
              <span>إجمالي البنود المرتبطة: <b>{counts.all}</b></span>
              <span>·</span>
              <span>نسبة الامتثال الكلية للجهة: <b>{d.progress}%</b></span>
            </div>
          </div>

          <div className="followup-top-actions">
            <button
              type="button"
              className="followup-btn"
              onClick={() => void openAuthenticatedUrl(`/api/admin/report/${uid}${cycleQs}`)}
            >
              📄 التقرير الرسمي
            </button>
            <button
              type="button"
              className="followup-btn gold"
              onClick={() => void openAuthenticatedUrl(`/api/admin/report/${uid}/pdf${cycleQs}`, true)}
            >
              📥 تصدير PDF معتمد
            </button>
            <a
              href="/guide.html"
              target="_blank"
              rel="noopener noreferrer"
              className="followup-btn"
            >
              📖 دليل التدقيق
            </a>
            <button type="button" className="followup-btn close" onClick={onClose}>
              إغلاق ✕
            </button>
          </div>
        </header>

        {/* شريط مؤشرات البنود والفلترة السريعة */}
        <div className="followup-summary-bar">
          <div className="followup-kpis">
            <button
              type="button"
              className={`followup-kpi-pill ${statusFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setStatusFilter('ALL')}
            >
              📋 جميع البنود <b>({counts.all})</b>
            </button>
            <button
              type="button"
              className={`followup-kpi-pill ${statusFilter === 'مطابق' ? 'active' : ''}`}
              onClick={() => setStatusFilter('مطابق')}
            >
              <span className="status-dot ok" /> مطابق <b>({counts.ok})</b>
            </button>
            <button
              type="button"
              className={`followup-kpi-pill ${statusFilter === 'ملاحظات' ? 'active' : ''}`}
              onClick={() => setStatusFilter('ملاحظات')}
            >
              <span className="status-dot warn" /> ملاحظات <b>({counts.warn})</b>
            </button>
            <button
              type="button"
              className={`followup-kpi-pill ${statusFilter === 'غير مطابق' ? 'active' : ''}`}
              onClick={() => setStatusFilter('غير مطابق')}
            >
              <span className="status-dot bad" /> غير مطابق <b>({counts.bad})</b>
            </button>
            {counts.scan > 0 && (
              <button
                type="button"
                className={`followup-kpi-pill ${statusFilter === 'غير مقروء' ? 'active' : ''}`}
                onClick={() => setStatusFilter('غير مقروء')}
              >
                <span className="status-dot scan" /> غير مقروء <b>({counts.scan})</b>
              </button>
            )}
            <button
              type="button"
              className={`followup-kpi-pill ${statusFilter === 'NONE' ? 'active' : ''}`}
              onClick={() => setStatusFilter('NONE')}
            >
              ⚪ بانتظار الرفع <b>({counts.none})</b>
            </button>
          </div>

          <div className="followup-progress-wrap">
            <span className="sm" style={{ fontWeight: 800, color: '#0f3b70' }}>
              نسبة الإنجاز: {d.progress}%
            </span>
            <div className="followup-progress-bar">
              <i style={{ width: `${Math.min(100, Math.max(0, d.progress))}%` }} />
            </div>
          </div>
        </div>

        {toast && (
          <div className={`followup-toast ${toast.type}`}>
            <span>{toast.text}</span>
            <button
              type="button"
              className="mini"
              onClick={() => setToast(null)}
              style={{ padding: '2px 8px' }}
            >
              ✕
            </button>
          </div>
        )}

        {/* مساحة العمل: قائمة البنود جانبياً + تفاصيل البند المختار */}
        <div className="followup-body">
          <aside className="followup-sidebar">
            <div className="followup-sidebar-search">
              <input
                placeholder="🔍 بحث برمز البند أو عنوانه أو اسم الملف..."
                value={stdSearch}
                onChange={(e) => setStdSearch(e.target.value)}
              />
            </div>
            <div className="followup-std-list">
              {filteredStandards.map((st) => {
                const isSelected = activeStd?.id === st.id;
                const tone = statusKey2(st.status || '');
                const activeFilesCount = st.history.filter((h) => !h.deleted).length;
                return (
                  <button
                    key={st.id}
                    type="button"
                    className={`followup-std-item tone-${tone} ${isSelected ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedStdId(st.id);
                      setOpenSubId(null);
                    }}
                  >
                    <span
                      style={{
                        background: isSelected ? '#0f3b70' : '#eef2f7',
                        color: isSelected ? '#fff' : '#0f3b70',
                        fontWeight: 800,
                        fontSize: '0.76rem',
                        padding: '3px 7px',
                        borderRadius: 6,
                      }}
                    >
                      {st.code}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 700,
                          fontSize: '0.84rem',
                          color: '#0f172a',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {st.title}
                      </div>
                      <div
                        style={{
                          fontSize: '0.73rem',
                          color: '#64748b',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          marginTop: 2,
                        }}
                      >
                        <span>{st.status ? chipLabel(st.status) : 'لم يُرفع دليل'}</span>
                        {st.score != null && <span>· {st.score}%</span>}
                        {activeFilesCount > 0 && <span>· {activeFilesCount} ملف</span>}
                      </div>
                    </div>
                    <span className={`status-dot ${tone}`} />
                  </button>
                );
              })}
              {filteredStandards.length === 0 && (
                <div style={{ textAlign: 'center', padding: '24px 12px', color: '#64748b', fontSize: '0.85rem' }}>
                  لا توجد بنود مطابقة للفلتر الحالي.
                </div>
              )}
            </div>
          </aside>

          <section className="followup-workspace">
            {activeStd ? (
              <>
                <div className="followup-std-header-card">
                  <div className="followup-std-nav-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          background: '#0f3b70',
                          color: '#fff',
                          fontWeight: 800,
                          fontSize: '0.82rem',
                          padding: '3px 10px',
                          borderRadius: 7,
                        }}
                      >
                        البند {activeStd.code}
                      </span>
                      <span className="sec-badge">{activeStd.section}</span>
                      {activeStd.approval && (
                        <span className="appr">يتطلب اعتماداً رسمياً</span>
                      )}
                      {(activeStd as any).learned && (
                        <span
                          className="chip warn"
                          title="ذاكرة التعلم: عدد التصحيحات السابقة لهذا البند وحجم التشديد المطبّق على عتبات التقييم تلقائياً"
                        >
                          🧠 ذاكرة تعلم: {(activeStd as any).learned.count} تصحيح(ات)
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button
                        type="button"
                        className="mini"
                        disabled={activeIndex <= 0}
                        onClick={() => {
                          if (activeIndex > 0) {
                            setSelectedStdId(filteredStandards[activeIndex - 1].id);
                            setOpenSubId(null);
                          }
                        }}
                      >
                        ◀ البند السابق
                      </button>
                      <span className="sm" style={{ fontWeight: 700, padding: '0 6px' }}>
                        {activeIndex + 1} / {filteredStandards.length}
                      </span>
                      <button
                        type="button"
                        className="mini"
                        disabled={activeIndex < 0 || activeIndex >= filteredStandards.length - 1}
                        onClick={() => {
                          if (activeIndex >= 0 && activeIndex < filteredStandards.length - 1) {
                            setSelectedStdId(filteredStandards[activeIndex + 1].id);
                            setOpenSubId(null);
                          }
                        }}
                      >
                        البند التالي ▶
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 260 }}>
                      <h3 style={{ margin: '0 0 6px', color: '#0f3b70', fontSize: '1.15rem' }}>
                        {activeStd.title}
                      </h3>
                      {activeStd.evidence && (
                        <div className="ev" style={{ marginTop: 8 }}>
                          <b>📌 الأدلة والشواهد المطلوبة:</b>
                          <ul style={{ margin: '6px 0 0', paddingInlineStart: 18, lineHeight: 1.7 }}>
                            {activeStd.evidence.split(/[،,\n؛;]+/).map((s) => s.replace(/^[\s\-•*\u2022]+/, '').trim()).filter(Boolean).map((item, i) => (
                              <li key={`${i}-${item}`}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {activeStd.questions && activeStd.questions.length > 0 && (
                        <details style={{ marginTop: 8, fontSize: '0.84rem', color: '#334155' }}>
                          <summary style={{ cursor: 'pointer', fontWeight: 700, color: '#0f3b70' }}>
                            ❓ أسئلة التحقق المرجعية للبند ({activeStd.questions.length})
                          </summary>
                          <ul className="qs" style={{ marginTop: 6 }}>
                            {activeStd.questions.map((q, idx) => (
                              <li key={idx}>{q}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>

                    <div
                      style={{
                        background: '#f8fafc',
                        border: '1px solid #e2e8f0',
                        borderRadius: 12,
                        padding: '10px 16px',
                        textAlign: 'center',
                        minWidth: 140,
                      }}
                    >
                      <div className="sm" style={{ fontWeight: 700 }}>الحكم الحالي للبند</div>
                      <div style={{ marginTop: 6 }}>
                        {activeStd.status ? (
                          <span className={`chip ${statusKey2(activeStd.status)}`} style={{ fontSize: '0.84rem' }}>
                            {chipLabel(activeStd.status)}
                          </span>
                        ) : (
                          <span className="chip">لم يُرفع دليل</span>
                        )}
                      </div>
                      {activeStd.score != null && (
                        <div style={{ marginTop: 6, fontWeight: 800, color: '#0f3b70', fontSize: '1.05rem' }}>
                          {activeStd.score}%
                        </div>
                      )}
                    </div>
                  </div>

                  {activeStd.code === 'C2' && (
                    <div
                      style={{
                        marginTop: 10,
                        padding: '8px 12px',
                        background: 'rgba(197, 155, 39, 0.08)',
                        border: '1px solid rgba(197, 155, 39, 0.25)',
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                        fontSize: '0.8rem',
                      }}
                    >
                      <span style={{ fontWeight: 700, color: '#0b192c' }}>📥 النماذج المعتمدة للمعيار:</span>
                      <a href="/api/templates/ZU-QP45F005-Paper-Exam-Form.docx/download" style={{ color: '#0b192c', fontWeight: 600, textDecoration: 'underline' }}>
                        📄 ورقي (ZU/QP45F005)
                      </a>
                      <span>·</span>
                      <a href="/api/templates/ZU-QP45F006-Electronic-Exam-Form.docx/download" style={{ color: '#0b192c', fontWeight: 600, textDecoration: 'underline' }}>
                        💻 إلكتروني (ZU/QP45F006)
                      </a>
                      <span>·</span>
                      <a href="/api/templates/ZU-QP45-Exam-Evaluation-Forms-EN.docx/download" style={{ color: '#0b192c', fontWeight: 600, textDecoration: 'underline' }}>
                        🌐 English Forms (ZU/QP45)
                      </a>
                    </div>
                  )}
                </div>

                {activeStd.history.length > 0 ? (
                  <>
                    {renderSubmissionCard(activeStd.history[0], true)}

                    {activeStd.history.length > 1 && (
                      <div className="followup-std-header-card" style={{ padding: '12px 18px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <b style={{ color: '#0f3b70', fontSize: '0.88rem' }}>
                            🗂️ سجل المرفوعات والنسخ السابقة لهذا البند ({activeStd.history.length - 1})
                          </b>
                          <button
                            type="button"
                            className="mini"
                            onClick={() =>
                              setShowAllHistory((prev) => ({
                                ...prev,
                                [activeStd.id]: !prev[activeStd.id],
                              }))
                            }
                          >
                            {showAllHistory[activeStd.id] ? 'إخفاء النسخ السابقة ▲' : 'عرض النسخ السابقة ▼'}
                          </button>
                        </div>

                        {showAllHistory[activeStd.id] && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
                            {activeStd.history.slice(1).map((h) => renderSubmissionCard(h, false))}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <div
                    className="followup-sub-card"
                    style={{ textAlign: 'center', padding: '36px 20px', color: '#64748b' }}
                  >
                    <div style={{ fontSize: '2rem', marginBottom: 8 }}>📭</div>
                    <b style={{ color: '#0f3b70', fontSize: '0.96rem' }}>
                      لم تقم الجهة برفع أي دليل موضوعي لهذا البند في هذه الدورة حتى الآن
                    </b>
                    <p className="sm" style={{ marginTop: 6 }}>
                      يمكنك الانتقال إلى بند آخر من القائمة الجانبية أو تصدير التقرير الرسمي لمتابعة النواقص.
                    </p>
                  </div>
                )}
              </>
            ) : (
              <div className="followup-sub-card" style={{ textAlign: 'center', padding: 30 }}>
                اختر بنداً من القائمة الجانبية لعرض التفاصيل والتقييم.
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/** تصنيف حيثيات التقييم إلى أقسامها الخمسة (يدعم الصيغة الحالية وصيغة الرموز القديمة). */
const REASON_SECTIONS: Array<[RegExp, 'verdict' | 'evidence' | 'gaps' | 'car' | 'note']> = [
  [/^[^\p{L}\p{N}]*(?:حكم التدقيق|حكم المدقق|تقييم معتمد)\s*:/u, 'verdict'],
  [/^[^\p{L}\p{N}]*(?:الأدلة الموضوعية المتحققة|الأدلة الموضوعية|شواهد وأدلة وُجدت|شواهد|أدلة)\s*:/u, 'evidence'],
  [/^[^\p{L}\p{N}]*(?:حالات عدم المطابقة والفجوات|حالات عدم المطابقة|فجوات ونواقص|فجوات|قصور في[^:]{0,40})\s*:/u, 'gaps'],
  [/^[^\p{L}\p{N}]*(?:الإجراء التصحيحي المطلوب|طلب إجراء تصحيحي(?:\s*\(CAR\))?|إجراء تصحيحي)\s*:/u, 'car'],
  [/^[^\p{L}\p{N}]*(?:ملاحظة المدقق|ملاحظة المعيار|خلاصة التدقيق)\s*:/u, 'note'],
];

function parseReasons(reasons: string[]) {
  const out = { verdict: '', evidence: '', gaps: '', car: '', note: '' };
  const others: string[] = [];
  const join = (a: string, b: string) => (a ? `${a}؛ ${b}` : b);

  for (const raw of reasons) {
    const r = (raw || '').trim();
    if (!r) continue;
    const hit = REASON_SECTIONS.find(([re]) => re.test(r));
    if (hit) {
      const key = hit[1];
      out[key] = join(out[key], r.replace(/^[^:]{1,60}:\s*/, '').trim());
    } else {
      others.push(r);
    }
  }

  if (others.length) out.note = join(out.note, others.join('\n'));
  if (!out.verdict && !out.evidence && !out.gaps && !out.car && !out.note && reasons.length > 0) {
    out.verdict = reasons.join('\n');
  }
  return out;
}

/** عناوين حيثيات التقييم الموحّدة بلغة ISO 19011. */
const REASON_LABELS = {
  verdict: 'حكم التدقيق',
  evidence: 'الأدلة الموضوعية المتحققة',
  gaps: 'حالات عدم المطابقة والفجوات',
  car: 'الإجراء التصحيحي المطلوب',
  note: 'ملاحظة المدقق',
} as const;

const REASON_KEYS = ['verdict', 'evidence', 'gaps', 'car', 'note'] as const;

function buildReasons(parts: Record<(typeof REASON_KEYS)[number], string>): string[] {
  return REASON_KEYS
    .map((k) => [k, (parts[k] || '').trim()] as const)
    .filter(([, text]) => text)
    .map(([k, text]) => `${REASON_LABELS[k]}: ${text}`);
}

function EvaluationEditor({
  sub,
  isOpen,
  onToggleOpen,
  onSave,
  onQuickFeedback,
}: {
  sub: { id: number; file: string; status: string; score: number; reasons: string[] };
  isOpen: boolean;
  onToggleOpen: (open: boolean) => void;
  onSave: (status: string, score: number, evaluation: string, reasons?: string[]) => void;
  onQuickFeedback: (msg: string, corr: string) => void;
}) {
  const [mode, setMode] = useState<'sections' | 'full'>('sections');
  const [status, setStatus] = useState(sub.status || 'غير مطابق');
  const [score, setScore] = useState<number>(sub.score ?? 0);

  const initialSections = useMemo(() => parseReasons(sub.reasons || []), [sub.reasons]);
  const [verdict, setVerdict] = useState(initialSections.verdict);
  const [evidence, setEvidence] = useState(initialSections.evidence);
  const [gaps, setGaps] = useState(initialSections.gaps);
  const [car, setCar] = useState(initialSections.car);
  const [note, setNote] = useState(initialSections.note);
  const [fullText, setFullText] = useState((sub.reasons || []).join('\n\n'));
  const [quickMsg, setQuickMsg] = useState('');
  const [quickCorr, setQuickCorr] = useState('');

  useEffect(() => {
    setStatus(sub.status || 'غير مطابق');
    setScore(sub.score ?? 0);
    const p = parseReasons(sub.reasons || []);
    setVerdict(p.verdict);
    setEvidence(p.evidence);
    setGaps(p.gaps);
    setCar(p.car);
    setNote(p.note);
    setFullText((sub.reasons || []).join('\n\n'));
  }, [sub]);

  const handleStatusChange = (newStatus: string) => {
    setStatus(newStatus);
    if (newStatus === 'مطابق' && score < 80) setScore(100);
    else if (newStatus === 'غير مطابق' && score > 30) setScore(0);
    else if (newStatus === 'ملاحظات' && (score === 0 || score === 100)) setScore(40);
  };

  const handleResetToOriginal = () => {
    if (window.confirm('هل تريد استعادة نص التقييم الأصلي؟')) {
      const p = parseReasons(sub.reasons || []);
      setVerdict(p.verdict);
      setEvidence(p.evidence);
      setGaps(p.gaps);
      setCar(p.car);
      setNote(p.note);
      setFullText((sub.reasons || []).join('\n\n'));
    }
  };

  const handleSave = () => {
    let finalReasons: string[] = [];
    let evalSummary = '';

    if (mode === 'sections') {
      finalReasons = buildReasons({ verdict, evidence, gaps, car, note });
      evalSummary = finalReasons.join('\n\n');
    } else {
      finalReasons = fullText
        .split('\n\n')
        .flatMap((b) => b.split('\n'))
        .map((s) => s.trim())
        .filter(Boolean);
      evalSummary = fullText.trim();
    }

    onSave(status, score, evalSummary, finalReasons);
  };

  return (
    <div style={{ marginTop: '6px' }}>
      {!isOpen ? (
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            className="mini"
            onClick={() => onToggleOpen(true)}
            style={{ background: '#fdfcf7', borderColor: '#c9a227', fontWeight: 600 }}
          >
            ✏️ تعديل التقييم وتدريب الـ AI
          </button>
          <span className="sm" style={{ color: '#888' }}>|</span>
          <button
            type="button"
            className="mini"
            style={{ background: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0', fontWeight: 700 }}
            onClick={() => {
              onQuickFeedback(quickMsg.trim() || 'تم الاعتماد كمطابق من شعبة الأيزو', 'مطابق');
              setQuickMsg('');
              setQuickCorr('');
            }}
            title="اعتماد فوري كـ مطابق (100%)"
          >
            ✓ اعتماد مطابق
          </button>
          <button
            type="button"
            className="mini"
            style={{ background: '#fffbeb', color: '#b45309', borderColor: '#fde68a', fontWeight: 700 }}
            onClick={() => {
              onQuickFeedback(quickMsg.trim() || 'تم التعديل إلى ملاحظات', 'ملاحظات');
              setQuickMsg('');
              setQuickCorr('');
            }}
            title="تغيير فوري إلى ملاحظات"
          >
            ⚠️ ملاحظات
          </button>
          <button
            type="button"
            className="mini red"
            style={{ fontWeight: 700 }}
            onClick={() => {
              onQuickFeedback(quickMsg.trim() || 'غير مطابق — يتطلب استكمال الدليل', 'غير مطابق');
              setQuickMsg('');
              setQuickCorr('');
            }}
            title="تغيير فوري إلى غير مطابق"
          >
            ✕ غير مطابق
          </button>
          <input
            type="text"
            placeholder="ملاحظة سريعة للجهة..."
            value={quickMsg}
            onChange={(e) => setQuickMsg(e.target.value)}
            style={{ fontSize: '.8rem', padding: '4px 8px', borderRadius: '6px', border: '1px solid #ccc', flex: 1, minWidth: '150px' }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (quickMsg.trim() || quickCorr)) {
                onQuickFeedback(quickMsg.trim(), quickCorr);
                setQuickMsg('');
                setQuickCorr('');
              }
            }}
          />
          {(quickMsg.trim() || quickCorr) && (
            <button
              type="button"
              className="mini primary"
              onClick={() => {
                onQuickFeedback(quickMsg.trim(), quickCorr);
                setQuickMsg('');
                setQuickCorr('');
              }}
            >
              إرسال
            </button>
          )}
        </div>
      ) : (
        <div className="eval-box">
          <div className="eval-box-header">
            <span className="eval-box-title">
              🧠 محرر التقييم المعتمد وقواعد تدريب الـ AI
            </span>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button className="mini" onClick={handleResetToOriginal} title="استعادة النص الحالي">
                🔄 استعادة الأصلي
              </button>
              <button className="mini" onClick={() => onToggleOpen(false)}>
                إلغاء ✕
              </button>
            </div>
          </div>

          {/* الحكم والنسبة */}
          <div className="eval-grid">
            <div className="eval-field">
              <label>الحكم المعتمد:</label>
              <select value={status} onChange={(e) => handleStatusChange(e.target.value)}>
                <option value="مطابق">✓ مطابق (مكتمل ومستوفي الشروط)</option>
                <option value="ملاحظات">⚠️ ملاحظات (مستوفي جزئياً مع نواقص)</option>
                <option value="غير مطابق">✕ غير مطابق (مرفوض / غير مستوفي)</option>
              </select>
            </div>

            <div className="eval-field">
              <label>نسبة الامتثال (Score %): {score}%</label>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={score}
                  onChange={(e) => setScore(Number(e.target.value))}
                  style={{ width: '70px' }}
                />
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={score}
                  onChange={(e) => setScore(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
              </div>
              <div className="eval-quick-group">
                {[0, 20, 40, 50, 70, 85, 100].map((val) => (
                  <button
                    key={val}
                    type="button"
                    className="eval-quick-btn"
                    onClick={() => setScore(val)}
                  >
                    {val}%
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Mode Switcher Tabs */}
          <div className="eval-tabs">
            <button
              type="button"
              className={`eval-tab-btn ${mode === 'sections' ? 'active' : ''}`}
              onClick={() => {
                if (mode === 'full') {
                  const p = parseReasons(fullText.split('\n'));
                  setVerdict(p.verdict);
                  setEvidence(p.evidence);
                  setGaps(p.gaps);
                  setCar(p.car);
                  setNote(p.note);
                }
                setMode('sections');
              }}
            >
              📑 تعديل أقسام حيثيات التقييم (حكم، أدلة، فجوات، إجراء تصحيحي، ملاحظة)
            </button>
            <button
              type="button"
              className={`eval-tab-btn ${mode === 'full' ? 'active' : ''}`}
              onClick={() => {
                if (mode === 'sections') {
                  setFullText(buildReasons({ verdict, evidence, gaps, car, note }).join('\n\n'));
                }
                setMode('full');
              }}
            >
              📝 تحرير النص المجمع كاملاً
            </button>
          </div>

          {/* Section inputs or full text */}
          {mode === 'sections' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div className="eval-section-item">
                <span className="eval-section-label">حكم التدقيق:</span>
                <textarea
                  className="eval-sub-textarea"
                  rows={2}
                  value={verdict}
                  onChange={(e) => setVerdict(e.target.value)}
                  placeholder="الملخص النهائي لحكم المدقق على الوثيقة..."
                />
              </div>

              <div className="eval-section-item">
                <span className="eval-section-label">الأدلة الموضوعية المتحققة:</span>
                <textarea
                  className="eval-sub-textarea"
                  rows={2}
                  value={evidence}
                  onChange={(e) => setEvidence(e.target.value)}
                  placeholder="الأدلة الموضوعية التي تم التحقق من وجودها..."
                />
              </div>

              <div className="eval-section-item">
                <span className="eval-section-label">حالات عدم المطابقة والفجوات:</span>
                <textarea
                  className="eval-sub-textarea"
                  rows={3}
                  value={gaps}
                  onChange={(e) => setGaps(e.target.value)}
                  placeholder="المتطلبات المفقودة أو النواقص التي استدعت هذا الحكم..."
                />
              </div>

              <div className="eval-section-item">
                <span className="eval-section-label">الإجراء التصحيحي المطلوب:</span>
                <textarea
                  className="eval-sub-textarea"
                  rows={2}
                  value={car}
                  onChange={(e) => setCar(e.target.value)}
                  placeholder="الإجراء التصحيحي المطلوب من الجهة وفق ISO 21001..."
                />
              </div>

              <div className="eval-section-item">
                <span className="eval-section-label">ملاحظة المدقق:</span>
                <textarea
                  className="eval-sub-textarea"
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="ملاحظات بنود المواصفة والتوجيه الإلزامي للذكاء الاصطناعي..."
                />
              </div>
            </div>
          ) : (
            <div className="eval-field">
              <label>نص التقييم الكامل (يمكن تعديل أو حذف أو إضافة أي فقرة):</label>
              <textarea
                className="eval-textarea"
                rows={8}
                value={fullText}
                onChange={(e) => setFullText(e.target.value)}
                style={{ minHeight: '160px', lineHeight: 1.6 }}
              />
            </div>
          )}

          <div className="eval-footer">
            <span className="sm" style={{ color: '#666' }}>
              💡 حفظ التقييم سيُحدث نتيجة الجهة ونسبتها فوراً ويُدرّب الـ AI كسابقة تدقيق معتمدة.
            </span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                className="eval-cancel-btn"
                onClick={() => onToggleOpen(false)}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="eval-save-btn"
                onClick={handleSave}
              >
                💾 حفظ التقييم المعتمد وتدريب الـ AI
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
function statusKey2(s: string) {
  return s === 'مطابق' ? 'ok' : s === 'ملاحظات' ? 'warn'
    : s === 'غير مطابق' ? 'bad' : 'scan';
}

/* ---------- إدارة الجهات والمستخدمين (التحكم الكامل) ---------- */
function UsersManagement() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [filter, setFilter] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [editUser, setEditUser] = useState<UserRow | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [msg, setMsg] = useState('');

  const load = () => {
    api<UserRow[]>('/admin/users')
      .then(setUsers)
      .catch((e) => setMsg(e.message || 'تعذر تحميل بيانات المستخدمين'));
  };

  useEffect(() => { load(); }, []);

  const deleteUser = async (u: UserRow) => {
    if (u.username === 'iso') {
      alert('لا يمكن تعطيل حساب مسؤول النظام الرئيسي (شعبة الأيزو)');
      return;
    }
    if (!window.confirm(`هل أنت متأكد من تعطيل/أرشفة حساب الجهة «${u.name}»؟ (سيتم إيقاف تسجيل الدخول مع الحفاظ على سجل الأدلة والتقارير).`)) {
      return;
    }
    try {
      await api(`/admin/users/${u.id}`, { method: 'DELETE' });
      await load();
      setMsg(`✅ تم تعطيل حساب الجهة «${u.name}» مع حفظ السجل التدقيقي`);
    } catch (e: any) {
      alert('تعذر التعطيل: ' + (e.message || e));
    }
  };

  const filtered = users.filter((u) => {
    const match = (u.name + ' ' + u.username).toLowerCase().includes(filter.toLowerCase());
    const sec = !sectionFilter || u.section === sectionFilter;
    return match && sec;
  });

  return (
    <div>
      {/* Top action & filter bar */}
      <section className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', flex: 1 }}>
          <input
            placeholder="🔍 بحث باسم الجهة أو اسم المستخدم..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            style={{ padding: '8px 12px', border: '1px solid var(--line)', borderRadius: '8px', minWidth: '220px' }}
          />
          <select
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value)}
            style={{ padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' }}
          >
            <option value="">🏢 كافة الأقسام والتصنيفات</option>
            {SECTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <span className="sm">إجمالي الحسابات: <b>{users.length}</b></span>
        </div>
        <button
          className="btn-guide"
          style={{ cursor: 'pointer' }}
          onClick={() => setShowAddModal(true)}
        >
          ➕ إضافة جهة / مستخدم جديد
        </button>
      </section>

      {msg && <p className="sub" style={{ margin: '10px 4px', color: 'var(--navy)', fontWeight: 600 }}>{msg}</p>}

      {/* Users table */}
      <table className="tbl" style={{ marginTop: '12px' }}>
        <thead>
          <tr>
            <th style={{ width: '40px' }}>#</th>
            <th>اسم الجهة / الكلية</th>
            <th>اسم المستخدم (يوزر)</th>
            <th>الرقم السري (كلمة المرور)</th>
            <th>التصنيف / القسم</th>
            <th>المعايير المربوطة</th>
            <th>الدور</th>
            <th>إجراءات التحكم والتعديل</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map((u, idx) => (
            <tr key={u.id}>
              <td className="num">{idx + 1}</td>
              <td>
                <b style={{ color: 'var(--navy)' }}>{u.name}</b>
                {u.created_at && <div className="sm" style={{ fontSize: '0.72rem' }}>أنشئ: {u.created_at}</div>}
              </td>
              <td>
                <code style={{ background: 'var(--soft)', padding: '2px 8px', borderRadius: '6px', fontWeight: 'bold' }}>
                  {u.username}
                </code>
              </td>
              <td>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{
                    fontWeight: 600,
                    background: '#f8fafd',
                    padding: '3px 8px',
                    borderRadius: '6px',
                    border: '1px solid #dce5f0',
                    minWidth: '120px',
                    textAlign: 'center',
                    color: u.has_password === false ? 'var(--bad)' : 'var(--muted)'
                  }}>
                    {u.has_password === false ? 'غير مُعيّنة' : 'مخفية لأسباب أمنية'}
                  </span>
                  <span className="sm" style={{ color: 'var(--muted)' }}>يتم التغيير من “تعديل كامل”</span>
                </div>
              </td>
              <td>
                <span className="sec">{u.section || 'عام'}</span>
              </td>
              <td className="num">
                {u.role === 'admin' ? '—' : `${u.standards_count} معيار`}
              </td>
              <td>
                <span className={`chip ${u.role === 'admin' ? 'ok' : 'scan'}`}>
                  {u.role === 'admin' ? '🛡️ مسؤول أيزو' : '🏛️ جهة'}
                </span>
              </td>
              <td>
                <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                  {u.is_active === false && (
                    <span className="chip bad">معطّل</span>
                  )}
                  <button
                    className="mini"
                    style={{ fontWeight: 600 }}
                    onClick={() => setEditUser(u)}
                  >
                    ✏️ تعديل كامل
                  </button>
                  {u.username !== 'iso' && u.is_active !== false && (
                    <button
                      className="mini red"
                      onClick={() => deleteUser(u)}
                      title="تعطيل حساب الجهة مع حفظ سجل الأدلة والتقارير"
                    >
                      🔒 تعطيل
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Edit User Modal */}
      {editUser && (
        <EditUserModal
          user={editUser}
          onClose={() => setEditUser(null)}
          onSaved={() => { setEditUser(null); load(); setMsg('✅ تم حفظ التعديلات بنجاح'); }}
        />
      )}

      {/* Add User Modal */}
      {showAddModal && (
        <AddUserModal
          onClose={() => setShowAddModal(false)}
          onAdded={() => { setShowAddModal(false); load(); setMsg('✅ أُضيفت الجهة ورُبطت بمعاييرها بنجاح'); }}
        />
      )}
    </div>
  );
}

function EditUserModal({ user, onClose, onSaved }: {
  user: UserRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(user.name);
  const [username, setUsername] = useState(user.username);
  const [password, setPassword] = useState('');
  const [section, setSection] = useState(user.section || SECTIONS[0]);
  const [role, setRole] = useState(user.role);
  const [isActive, setIsActive] = useState(user.is_active !== false);
  const [showPw, setShowPw] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const generateRandomPw = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$%';
    let p = 'Zu@';
    for (let i = 0; i < 9; i++) p += chars[Math.floor(Math.random() * chars.length)];
    setPassword(p);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErr('');
    try {
      const payload: any = { name, username, section, role, is_active: isActive };
      if (password.trim()) payload.password = password;
      await api(`/admin/users/${user.id}`, {
        method: 'PUT',
        json: payload,
      });
      onSaved();
    } catch (e: any) {
      setErr(e.message || 'فشل التعديل');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="box" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '520px' }}>
        <header className="std-head">
          <h3>✏️ تعديل بيانات الجهة / المستخدم</h3>
          <button className="mini" onClick={onClose}>✕ إغلاق</button>
        </header>

        {err && <p className="err" style={{ margin: '8px 0' }}>{err}</p>}

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '14px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '4px' }}>
              اسم الجهة / الكلية / الوحدة:
            </label>
            <input
              style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' }}
              value={name}
              required
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '4px' }}>
              اسم المستخدم (Username):
            </label>
            <input
              style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px', fontFamily: 'monospace' }}
              value={username}
              required
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
              <label style={{ fontSize: '0.85rem', fontWeight: 600 }}>
                كلمة مرور جديدة (اتركها فارغة للإبقاء على الحالية):
              </label>
              <button
                type="button"
                className="mini"
                onClick={generateRandomPw}
                title="توليد كلمة مرور عشوائية بسيطة"
              >
                🎲 توليد كلمة جديدة
              </button>
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                type={showPw ? 'text' : 'password'}
                style={{ flex: 1, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px', fontFamily: 'monospace' }}
                value={password}
                minLength={10}
                placeholder="10 أحرف على الأقل، 3 أنواع"
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="mini"
                onClick={() => setShowPw(!showPw)}
              >
                {showPw ? '🙈' : '👁️'}
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '4px' }}>
                القسم / التصنيف:
              </label>
              <select
                style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' }}
                value={section}
                disabled={role === 'admin'}
                onChange={(e) => setSection(e.target.value)}
              >
                {SECTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '4px' }}>
                رتبة الحساب (الدور):
              </label>
              <select
                style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' }}
                value={role}
                disabled={user.username === 'iso'}
                onChange={(e) => setRole(e.target.value as any)}
              >
                <option value="unit">🏛️ جهة تدقيق عادية</option>
                <option value="admin">🛡️ مسؤول أيزو (شعبة الجودة)</option>
              </select>
            </div>
          </div>

          {user.username !== 'iso' && (
            <label className="chk" style={{ fontSize: '0.85rem', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
              />
              الحساب مفعّل (يُسمح بتسجيل الدخول)
            </label>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
            <button type="button" className="mini" onClick={onClose}>إلغاء</button>
            <button type="submit" className="primary" style={{ marginTop: 0 }} disabled={loading}>
              {loading ? '⏳ جارٍ الحفظ...' : '💾 حفظ التعديلات'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function AddUserModal({ onClose, onAdded }: {
  onClose: () => void;
  onAdded: () => void;
}) {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [section, setSection] = useState(SECTIONS[0]);
  const [showPw, setShowPw] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const generateRandomPw = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$%';
    let p = 'Zu@';
    for (let i = 0; i < 9; i++) p += chars[Math.floor(Math.random() * chars.length)];
    setPassword(p);
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErr('');
    try {
      await api('/admin/units', {
        json: { name, username, password, section },
      });
      onAdded();
    } catch (e: any) {
      setErr(e.message || 'فشلت إضافة الجهة');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal" onClick={onClose}>
      <div className="box" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '520px' }}>
        <header className="std-head">
          <h3>➕ إضافة جهة / مستخدم جديد</h3>
          <button className="mini" onClick={onClose}>✕ إغلاق</button>
        </header>

        {err && <p className="err" style={{ margin: '8px 0' }}>{err}</p>}

        <form onSubmit={handleAdd} style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '14px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '4px' }}>
              اسم الجهة / الكلية / المركز:
            </label>
            <input
              placeholder="مثال: كلية العلوم التربوية"
              style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' }}
              value={name}
              required
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '4px' }}>
              اسم المستخدم (Username للجهة):
            </label>
            <input
              placeholder="مثال: edu"
              style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px', fontFamily: 'monospace' }}
              value={username}
              required
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
              <label style={{ fontSize: '0.85rem', fontWeight: 600 }}>
                كلمة المرور (الرقم السري):
              </label>
              <button
                type="button"
                className="mini"
                onClick={generateRandomPw}
                title="توليد كلمة مرور عشوائية"
              >
                🎲 توليد كلمة مرور
              </button>
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                type={showPw ? 'text' : 'password'}
                placeholder="10 أحرف على الأقل، 3 أنواع"
                style={{ flex: 1, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px', fontFamily: 'monospace' }}
                value={password}
                required
                minLength={10}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="mini"
                onClick={() => setShowPw(!showPw)}
              >
                {showPw ? '🙈' : '👁️'}
              </button>
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '4px' }}>
              القسم / التصنيف (يربط المعايير التلقائية):
            </label>
            <select
              style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' }}
              value={section}
              onChange={(e) => setSection(e.target.value)}
            >
              {SECTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <span className="sm" style={{ display: 'block', marginTop: '4px' }}>
              * سيربط النظام هذه الجهة بالمعايير المشتركة + معايير القسم المختار تلقائياً.
            </span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
            <button type="button" className="mini" onClick={onClose}>إلغاء</button>
            <button type="submit" className="primary" style={{ marginTop: 0 }} disabled={loading}>
              {loading ? '⏳ جارٍ الإضافة...' : '➕ إضافة وتفعيل الجهة'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ---------- ضبط الوثائق ---------- */
function DocumentsPanel() {
  const empty = { code: '', title: '', doc_type: 'إجراء', owner: '', version: '1.0', status: 'معتمد', approved_by: '', approved_at: '', next_review: '', notes: '' };
  const [rows, setRows] = useState<ControlledDoc[]>([]);
  const [f, setF] = useState(empty);
  const [editId, setEditId] = useState<number | null>(null);
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const load = () => api<ControlledDoc[]>('/admin/documents').then(setRows).catch((e) => setMsg(e.message || 'تعذر تحميل الوثائق'));
  useEffect(() => { load(); }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg('');
    try {
      if (editId) await api(`/admin/documents/${editId}`, { json: f });
      else await api('/admin/documents', { json: f });
      setF(empty); setEditId(null); await load(); setMsg('✅ تم الحفظ');
    } catch (e: any) { setMsg(e.message || 'فشل الحفظ'); }
  };
  const upload = async (id: number, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const token = getToken();
    const r = await fetch(`/api/admin/documents/${id}/file`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: fd,
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || 'فشل الرفع');
    await load();
  };
  const filtered = rows.filter((r) => !q.trim() || [r.code, r.title, r.owner, r.doc_type, r.status].join(' ').includes(q.trim()));

  return <div>
    <section className="card">
      <div className="card-head"><h3 style={{margin:0}}>📁 سجل الوثائق الموثقة (ISO 7.5)</h3>
        <span className="chip scan">{rows.length} وثيقة</span></div>
      <p className="sm" style={{color:'var(--muted)'}}>سجل رئيسي بسيط: كود، إصدار، مالك، اعتماد، تاريخ مراجعة تالي، ملف معتمد مع أرشفة الإصدارات السابقة.</p>
      <form className="row-form" onSubmit={save}>
        <input placeholder="رمز الوثيقة (ZU-QP...)" value={f.code} onChange={e=>setF({...f,code:e.target.value})} />
        <input placeholder="عنوان الوثيقة *" value={f.title} required onChange={e=>setF({...f,title:e.target.value})} style={{minWidth:220}} />
        <select value={f.doc_type} onChange={e=>setF({...f,doc_type:e.target.value})}>{['سياسة','إجراء','تعليمة عمل','نموذج','سجل','خطة','دليل'].map(x=><option key={x}>{x}</option>)}</select>
        <input placeholder="المالك/الجهة" value={f.owner} onChange={e=>setF({...f,owner:e.target.value})} />
        <input placeholder="الإصدار" value={f.version} onChange={e=>setF({...f,version:e.target.value})} style={{width:90}} />
        <select value={f.status} onChange={e=>setF({...f,status:e.target.value})}>{['مسودة','معتمد','قيد المراجعة','ملغى'].map(x=><option key={x}>{x}</option>)}</select>
        <input placeholder="معتمد من" value={f.approved_by} onChange={e=>setF({...f,approved_by:e.target.value})} />
        <input type="date" value={f.approved_at} onChange={e=>setF({...f,approved_at:e.target.value})} title="تاريخ الاعتماد" />
        <input type="date" value={f.next_review} onChange={e=>setF({...f,next_review:e.target.value})} title="المراجعة القادمة" />
        <input placeholder="ملاحظات" value={f.notes} onChange={e=>setF({...f,notes:e.target.value})} style={{minWidth:180}} />
        <button className="primary">{editId ? 'حفظ التعديل' : 'إضافة وثيقة'}</button>
        {editId && <button type="button" className="mini" onClick={()=>{setEditId(null);setF(empty);}}>إلغاء</button>}
      </form>
      {msg && <p className="sub">{msg}</p>}
    </section>
    <div className="filter-panel"><div className="filter-row">
      <input className="filter-input" placeholder="بحث بالكود/العنوان/المالك/الحالة..." value={q} onChange={e=>setQ(e.target.value)} />
      <span className="sm" style={{color:'var(--muted)'}}>المعروض: {filtered.length}</span>
    </div></div>
    <table className="tbl"><thead><tr><th>الكود</th><th>الوثيقة</th><th>النوع</th><th>المالك</th><th>إصدار</th><th>الحالة</th><th>المراجعة القادمة</th><th>الملف والإصدارات</th><th>إجراء</th></tr></thead>
      <tbody>{filtered.map(d => <tr key={d.id}>
        <td><code>{d.code || '—'}</code></td>
        <td><b>{d.title}</b><div className="sm" style={{color:'var(--muted)'}}>{d.approved_by ? `اعتماد: ${d.approved_by}` : ''} {d.approved_at ? `(${d.approved_at})` : ''}</div></td>
        <td>{d.doc_type}</td><td>{d.owner || '—'}</td><td className="num">{d.version}</td>
        <td><span className={`chip ${d.status==='معتمد'?'ok':d.status==='ملغى'?'bad':d.status==='قيد المراجعة'?'warn':'scan'}`}>{d.status}</span></td>
        <td className="sm" style={d.review_due ? { color: 'var(--bad)', fontWeight: 700 } : undefined}>
          {d.next_review || '—'} {d.review_due ? ' (مستحقة)' : ''}
        </td>
        <td>
          {d.download_url ? (
            <button type="button" className="mini" onClick={() => void openAuthenticatedUrl(d.download_url)}>تحميل</button>
          ) : (
            <span className="sm" style={{color:'#94a3b8'}}>لا ملف</span>
          )}
          <label className="mini" style={{marginInlineStart:6,cursor:'pointer'}}>رفع<input type="file" accept=".pdf,.docx" style={{display:'none'}} onChange={e=>{const file=e.target.files?.[0]; if(file) upload(d.id,file).catch(err=>alert(err.message)); e.currentTarget.value='';}} /></label>
          {d.versions && d.versions.length > 0 && (
            <div className="sm" style={{ marginTop: 4 }}>
              إصدارات سابقة ({d.versions.length}):{' '}
              {d.versions.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className="mini"
                  style={{ fontSize: '0.7rem', padding: '1px 6px', marginInlineEnd: 4 }}
                  onClick={() => void openAuthenticatedUrl(v.download_url)}
                  title={`${v.filename} (${v.created_at})`}
                >
                  v{v.version}
                </button>
              ))}
            </div>
          )}
        </td>
        <td style={{whiteSpace:'nowrap'}}><button className="mini" onClick={()=>{setEditId(d.id);setF({code:d.code,title:d.title,doc_type:d.doc_type,owner:d.owner,version:d.version,status:d.status,approved_by:d.approved_by,approved_at:d.approved_at,next_review:d.next_review,notes:d.notes});}}>تعديل</button> <button className="mini red" onClick={async()=>{if(!confirm('حذف الوثيقة؟')) return; await api(`/admin/documents/${d.id}`,{method:'DELETE'}); load();}}>حذف</button></td>
      </tr>)}{filtered.length===0 && <tr><td colSpan={9} style={{textAlign:'center',padding:20,color:'#888'}}>لا توجد وثائق.</td></tr>}</tbody></table>
  </div>;
}

/* ---------- اختيار الجهة/النطاق ---------- */
const SCOPE_PRESETS = ['جهة واحدة', 'جميع الكليات', 'جميع الجهات الإدارية', 'جميع الجهات (كليات + إداري)', 'نطاق مخصص'];
function useUnitOptions() {
  const [units, setUnits] = useState<UnitRow[]>([]);
  useEffect(() => { api<UnitRow[]>('/admin/units').then(setUnits).catch(() => {}); }, []);
  const colleges = useMemo(() => units.filter(u => u.name.includes('كلية') || u.section === 'كليات'), [units]);
  const adminUnits = useMemo(() => units.filter(u => !(u.name.includes('كلية') || u.section === 'كليات')), [units]);
  return { units, colleges, adminUnits };
}
function resolvePreset(preset: string, units: UnitRow[], colleges: UnitRow[], adminUnits: UnitRow[], selected: string[], custom: string) {
  if (preset === 'جميع الكليات') return colleges.map(u => u.name).join('، ');
  if (preset === 'جميع الجهات الإدارية') return adminUnits.map(u => u.name).join('، ');
  if (preset === 'جميع الجهات (كليات + إداري)') return units.map(u => u.name).join('، ');
  if (preset === 'نطاق مخصص') return custom.trim();
  return selected.join('، ');
}
function ScopePicker({ label, value, onChange, units, colleges, adminUnits }: {
  label: string; value: string; onChange: (v: string) => void;
  units: UnitRow[]; colleges: UnitRow[]; adminUnits: UnitRow[];
}) {
  const preset = SCOPE_PRESETS.includes(value) ? value
    : value === colleges.map(u=>u.name).join('، ') && colleges.length ? 'جميع الكليات'
    : value === adminUnits.map(u=>u.name).join('، ') && adminUnits.length ? 'جميع الجهات الإدارية'
    : value === units.map(u=>u.name).join('، ') && units.length ? 'جميع الجهات (كليات + إداري)'
    : value ? 'جهة واحدة' : 'جهة واحدة';
  const [mode, setMode] = useState(preset);
  const [selected, setSelected] = useState<string[]>(value && !SCOPE_PRESETS.includes(value) ? value.split('، ').filter(Boolean) : []);
  const [custom, setCustom] = useState('');

  useEffect(() => { onChange(resolvePreset(mode, units, colleges, adminUnits, selected, custom)); }, [mode, selected, custom, units, colleges, adminUnits]); // eslint-disable-line

  const toggle = (name: string) => setSelected(s => s.includes(name) ? s.filter(x=>x!==name) : [...s, name]);
  const list = mode === 'جميع الكليات' ? colleges : mode === 'جميع الجهات الإدارية' ? adminUnits : mode === 'جميع الجهات (كليات + إداري)' ? units : [];

  return <div style={{display:'flex',flexDirection:'column',gap:6,minWidth:260,flex:1}}>
    <label className="sm" style={{fontWeight:700}}>{label}</label>
    <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
      <select value={mode} onChange={e=>{ setMode(e.target.value); if(e.target.value!=='جهة واحدة') setSelected([]); }}>
        {SCOPE_PRESETS.map(p => <option key={p}>{p}</option>)}
      </select>
      {mode === 'جهة واحدة' && <select value="" onChange={e=>{ const v=e.target.value; if(v && !selected.includes(v)) setSelected(s=>[...s,v]); }}>
        <option value="">+ اختر جهة...</option>
        <optgroup label="الكليات">{colleges.map(u => <option key={u.id} value={u.name}>{u.name}</option>)}</optgroup>
        <optgroup label="الدوائر/المراكز">{adminUnits.map(u => <option key={u.id} value={u.name}>{u.name}</option>)}</optgroup>
      </select>}
    </div>
    {mode === 'جهة واحدة' && selected.length > 0 && <div style={{display:'flex',gap:4,flexWrap:'wrap'}}>
      {selected.map(n => <span key={n} className="chip scan" style={{cursor:'pointer'}} onClick={()=>toggle(n)} title="إزالة">{n} ✕</span>)}
    </div>}
    {(mode === 'جميع الكليات' || mode === 'جميع الجهات الإدارية' || mode === 'جميع الجهات (كليات + إداري)') && <div className="sm" style={{color:'var(--muted)'}}>يشمل: {list.map(u=>u.name).join('، ') || '—'}</div>}
    {mode === 'نطاق مخصص' && <input placeholder="اكتب نطاق التدقيق..." value={custom} onChange={e=>setCustom(e.target.value)} />}
  </div>;
}

/* ---------- التدقيق الداخلي/الخارجي ---------- */
function AuditsPanel() {
  const empty = { ref:'', audit_type:'داخلي', scope:'', standard_ref:'ISO 21001:2025', auditee:'', auditors:'', planned_date:'', status:'مخطط', summary:'' };
  const [rows, setRows] = useState<AuditProgram[]>([]);
  const [f, setF] = useState(empty);
  const [sel, setSel] = useState<AuditProgram | null>(null);
  const [msg, setMsg] = useState('');
  const { units, colleges, adminUnits } = useUnitOptions();
  const load = () => api<AuditProgram[]>('/admin/audits').then(setRows).catch((e) => setMsg(e.message || 'تعذر تحميل الدورات'));
  useEffect(() => { load(); }, []);
  const open = async (id: number) => { try { setSel(await api<AuditProgram>(`/admin/audits/${id}`)); } catch (e: any) { setMsg(e.message || 'تعذر فتح الدورة'); } };
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg('');
    if (!f.auditee.trim()) { setMsg('يرجى اختيار الجهة/النطاق المدقق'); return; }
    try { const r = await api<{audit:AuditProgram}>('/admin/audits', { json: f }); setF(empty); await load(); setSel(r.audit); setMsg('✅ أُنشئت دورة التدقيق'); }
    catch (e:any){ setMsg(e.message||'فشل'); }
  };
  const delAudit = async (a: AuditProgram) => {
    if (!window.confirm(`حذف دورة التدقيق ${a.ref} وجميع نتائجها؟`)) return;
    try {
      await api(`/admin/audits/${a.id}`, { method: 'DELETE' });
      await load();
      setMsg(`✅ حُذفت دورة التدقيق ${a.ref}`);
    } catch (e: any) {
      alert(e.message || 'تعذر حذف دورة التدقيق');
    }
  };
  return <div>
    <section className="card">
      <div className="card-head"><h3 style={{margin:0}}>🔎 برنامج التدقيق (داخلي/خارجي) — ISO 19011</h3><span className="chip scan">{rows.length} دورة</span></div>
      <p className="sm" style={{color:'var(--muted)'}}>دورة واحدة، نموذج نتائج موحّد: مطابقة / OFI / NC بسيطة / NC رئيسية. أي NC يمكن تحويلها إلى CAPA.</p>
      <form onSubmit={save} style={{display:'grid',gap:10}}>
        <div style={{display:'flex',gap:10,flexWrap:'wrap',alignItems:'end'}}>
          <label className="sm" style={{fontWeight:700}}>نوع التدقيق<select value={f.audit_type} onChange={e=>setF({...f,audit_type:e.target.value})}><option>داخلي</option><option>خارجي</option></select></label>
          <ScopePicker label="الجهة/النطاق المدقق *" value={f.auditee} onChange={v=>setF({...f,auditee:v})} units={units} colleges={colleges} adminUnits={adminUnits} />
        </div>
        <div className="row-form">
          <input placeholder="نطاق التدقيق (المعايير/العمليات المشمولة)" value={f.scope} onChange={e=>setF({...f,scope:e.target.value})} style={{minWidth:220,flex:1}} />
          <input placeholder="الفريق/الجهة المانحة" value={f.auditors} onChange={e=>setF({...f,auditors:e.target.value})} />
          <input type="date" value={f.planned_date} onChange={e=>setF({...f,planned_date:e.target.value})} />
          <select value={f.status} onChange={e=>setF({...f,status:e.target.value})}>{['مخطط','قيد التنفيذ','تقرير صادر','مغلق'].map(x=><option key={x}>{x}</option>)}</select>
          <button className="primary">إنشاء دورة</button>
        </div>
      </form>
      {msg && <p className="sub" style={{color:msg.startsWith('✅')?'var(--ok)':'var(--bad)'}}>{msg}</p>}
    </section>
    <table className="tbl"><thead><tr><th>المرجع</th><th>النوع</th><th>الجهة/النطاق</th><th>التاريخ</th><th>الحالة</th><th>نتائج/NC</th><th>إجراء</th></tr></thead>
      <tbody>{rows.map(a=><tr key={a.id}>
        <td><code>{a.ref}</code></td><td><span className={`chip ${a.audit_type==='خارجي'?'warn':'scan'}`}>{a.audit_type}</span></td>
        <td><b>{a.auditee||'—'}</b><div className="sm" style={{color:'var(--muted)'}}>{a.scope}</div></td>
        <td className="sm">{a.planned_date||'—'}</td><td><span className={`chip ${a.status==='مغلق'?'ok':a.status==='تقرير صادر'?'scan':'warn'}`}>{a.status}</span></td>
        <td className="num">{a.findings_count} / <b style={{color:a.nc_count?'#dc2626':'inherit'}}>{a.nc_count} NC</b></td>
        <td style={{ whiteSpace: 'nowrap' }}>
          <button className="mini" onClick={()=>open(a.id)}>فتح</button>{' '}
          {a.status !== 'مغلق' && (
            <button className="mini red" onClick={() => void delAudit(a)}>حذف</button>
          )}
        </td>
      </tr>)}{rows.length===0 && <tr><td colSpan={7} style={{textAlign:'center',padding:20,color:'#888'}}>لا توجد دورات تدقيق.</td></tr>}</tbody></table>
    {sel && <AuditDetailModal audit={sel} units={units} colleges={colleges} adminUnits={adminUnits} onClose={()=>setSel(null)} onChanged={async()=>{await load(); await open(sel.id);}} />}
  </div>;
}

function AuditDetailModal({ audit, units, colleges, adminUnits, onClose, onChanged }: { audit: AuditProgram; units: UnitRow[]; colleges: UnitRow[]; adminUnits: UnitRow[]; onClose:()=>void; onChanged:()=>Promise<void> }) {
  const [a, setA] = useState(audit);
  const [f, setF] = useState({ clause:'', unit_name:audit.auditee||'', finding_type:'OFI', description:'', evidence:'', owner:'', due_date:'', status:'مفتوح' });
  useEffect(()=>{ setA(audit); setF(x=>({...x, unit_name:audit.auditee||x.unit_name})); }, [audit]);
  const saveAudit = async () => {
    try {
      await api(`/admin/audits/${a.id}`, { json: { ref:a.ref,audit_type:a.audit_type,scope:a.scope,standard_ref:a.standard_ref,auditee:a.auditee,auditors:a.auditors,planned_date:a.planned_date,status:a.status,summary:a.summary } });
      await onChanged();
    } catch (e: any) {
      alert(e.message || 'تعذر حفظ الدورة');
    }
  };
  const addFinding = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api(`/admin/audits/${a.id}/findings`, { json: f });
      setF({ ...f, clause:'', description:'', evidence:'' });
      await onChanged();
    } catch (ex: any) {
      alert(ex.message || 'تعذر إضافة النتيجة');
    }
  };
  const mkCapa = async (fid: number) => {
    try {
      await api(`/admin/findings/${fid}/create-capa`, { method:'POST' });
      await onChanged();
      alert('تم إنشاء/فتح سجل CAPA لهذه النتيجة.');
    } catch (ex: any) {
      alert(ex.message || 'تعذر إنشاء CAPA');
    }
  };
  const uploadReport = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const token = getToken();
    const r = await fetch(`/api/admin/audits/${a.id}/report`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      body: fd,
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || 'فشل رفع التقرير');
    await onChanged();
  };
  return <div className="modal" role="dialog" aria-modal="true" onClick={onClose}><div className="box wide" onClick={e=>e.stopPropagation()}>
    <header className="std-head"><div><h3>🔎 {a.ref} — {a.audit_type}</h3><div className="sm" style={{color:'var(--muted)'}}>{a.auditee} {a.scope?`· ${a.scope}`:''}</div></div><button className="mini" onClick={onClose}>إغلاق ✕</button></header>
    <div className="row-form" style={{marginBottom:10}}>
      <select value={a.status} onChange={e=>setA({...a,status:e.target.value})}>{['مخطط','قيد التنفيذ','تقرير صادر','مغلق'].map(x=><option key={x}>{x}</option>)}</select>
      <input value={a.auditors} onChange={e=>setA({...a,auditors:e.target.value})} placeholder="الفريق/الجهة المانحة" />
      <input type="date" value={a.planned_date||''} onChange={e=>setA({...a,planned_date:e.target.value})} />
      <button className="mini" onClick={saveAudit}>حفظ الدورة</button>
      {a.report_url ? <button type="button" className="mini" onClick={() => void openAuthenticatedUrl(a.report_url)}>تنزيل التقرير</button> : null}
      <label className="mini" style={{cursor:'pointer'}}>رفع تقرير<input type="file" accept=".pdf,.docx" style={{display:'none'}} onChange={e=>{const file=e.target.files?.[0]; if(file) uploadReport(file).catch(err=>alert(err.message)); e.currentTarget.value='';}} /></label>
    </div>
    <div style={{marginBottom:10}}><ScopePicker label="الجهة/النطاق المدقق" value={a.auditee} onChange={v=>setA({...a,auditee:v})} units={units} colleges={colleges} adminUnits={adminUnits} /></div>
    <textarea value={a.summary||''} onChange={e=>setA({...a,summary:e.target.value})} placeholder="ملخص تقرير التدقيق..." style={{width:'100%',minHeight:60,marginBottom:10}} />
    {audit.status !== 'مغلق' && (
      <section className="card" style={{margin:0}}>
        <h4 style={{marginTop:0}}>إضافة نتيجة تدقيق</h4>
        <form className="row-form" onSubmit={addFinding}>
          <input placeholder="البند/المعيار" value={f.clause} onChange={e=>setF({...f,clause:e.target.value})} style={{width:120}} />
          <select value={f.unit_name} onChange={e=>setF({...f,unit_name:e.target.value})} style={{minWidth:180}}>
            <option value={a.auditee}>{a.auditee || 'نفس نطاق الدورة'}</option>
            <optgroup label="الكليات">{colleges.map(u=><option key={u.id} value={u.name}>{u.name}</option>)}</optgroup>
            <optgroup label="الدوائر/المراكز">{adminUnits.map(u=><option key={u.id} value={u.name}>{u.name}</option>)}</optgroup>
          </select>
          <select value={f.finding_type} onChange={e=>setF({...f,finding_type:e.target.value})}>{['مطابقة','OFI','NC بسيطة','NC رئيسية'].map(x=><option key={x}>{x}</option>)}</select>
          <input placeholder="وصف النتيجة *" required value={f.description} onChange={e=>setF({...f,description:e.target.value})} style={{minWidth:220}} />
          <input placeholder="المسؤول" value={f.owner} onChange={e=>setF({...f,owner:e.target.value})} />
          <input type="date" value={f.due_date} onChange={e=>setF({...f,due_date:e.target.value})} />
          <button className="primary">إضافة نتيجة</button>
        </form>
      </section>
    )}
    <table className="tbl" style={{marginTop:10}}><thead><tr><th>البند</th><th>الجهة</th><th>التصنيف</th><th>الوصف</th><th>المسؤول/الموعد</th><th>CAPA</th></tr></thead>
      <tbody>{(a.findings||[]).map(fd=><tr key={fd.id}>
        <td><code>{fd.clause||'—'}</code></td><td>{fd.unit_name||'—'}</td>
        <td><span className={`chip ${fd.finding_type==='مطابقة'?'ok':fd.finding_type==='OFI'?'warn':'bad'}`}>{fd.finding_type}</span></td>
        <td className="sm">{fd.description}{fd.evidence?<div style={{color:'var(--muted)'}}>دليل: {fd.evidence}</div>:null}</td>
        <td className="sm">{fd.owner||'—'}<div>{fd.due_date||''}</div></td>
        <td>{fd.finding_type.includes('NC') || fd.finding_type==='OFI' ? (fd.capa_id ? <span className="chip ok">CAPA #{fd.capa_id}</span> : <button className="mini" onClick={()=>mkCapa(fd.id)}>إنشاء CAPA</button>) : '—'}</td>
      </tr>)}{(!a.findings||a.findings.length===0) && <tr><td colSpan={6} style={{textAlign:'center',padding:16,color:'#888'}}>لا نتائج بعد.</td></tr>}</tbody></table>
  </div></div>;
}

/* ---------- CAPA ---------- */
const CAPA_STATUS_LIST = ['مفتوح', 'تحليل السبب', 'خطة تصحيحية', 'قيد التنفيذ', 'تحقق الفاعلية', 'مغلق'];
function CapaPanel() {
  const empty = { source:'تدقيق داخلي', unit_name:'', clause:'', nc_type:'NC بسيطة', problem:'', containment:'', root_cause:'', corrective_action:'', owner:'', due_date:'', status:'مفتوح', evidence:'', effectiveness:'' };
  const [rows, setRows] = useState<CapaRecord[]>([]);
  const [f, setF] = useState(empty);
  const [edit, setEdit] = useState<CapaRecord | null>(null);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState('');
  const { units, colleges, adminUnits } = useUnitOptions();
  const load = () => api<CapaRecord[]>('/admin/capas').then(setRows).catch((e) => setMsg(e.message || 'تعذر تحميل سجلات CAPA'));
  useEffect(() => { load(); }, []);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg('');
    if (!f.unit_name.trim()) { setMsg('يرجى اختيار الجهة/النطاق'); return; }
    try {
      await api('/admin/capas', { json: f });
      setF(empty);
      await load();
      setMsg('✅ تم إنشاء سجل CAPA');
    } catch (ex: any) {
      setMsg(ex.message || 'فشل إنشاء CAPA');
    }
  };
  const saveEdit = async () => {
    if (!edit) return;
    try {
      await api(`/admin/capas/${edit.id}`, {
        json: {
          source: edit.source,
          unit_name: edit.unit_name,
          clause: edit.clause,
          nc_type: edit.nc_type,
          problem: edit.problem,
          containment: edit.containment,
          root_cause: edit.root_cause,
          corrective_action: edit.corrective_action,
          owner: edit.owner,
          due_date: edit.due_date,
          status: edit.status,
          evidence: edit.evidence,
          effectiveness: edit.effectiveness,
        },
      });
      setEdit(null);
      await load();
      setMsg('✅ تم تحديث سجل CAPA');
    } catch (ex: any) {
      alert(ex.message || 'تعذر حفظ CAPA');
    }
  };
  const filtered = rows.filter(r => !q.trim() || [r.ref,r.source,r.unit_name,r.clause,r.nc_type,r.problem,r.owner,r.status].join(' ').includes(q.trim()));
  const openCount = rows.filter(r=>r.status!=='مغلق').length;
  return <div>
    <section className="card">
      <div className="card-head"><h3 style={{margin:0}}>🛠️ سجل عدم المطابقة والإجراءات التصحيحية (CAPA) — ISO 10.2</h3><span className="chip bad">{openCount} مفتوح</span></div>
      <p className="sm" style={{color:'var(--muted)'}}>الحلقة الكاملة: احتواء فوري → تحليل السبب → خطة تصحيحية → قيد التنفيذ → تحقق الفاعلية → مغلق (يشترط اكتمال الحقول قبل الإغلاق).</p>
      <form onSubmit={save} style={{display:'grid',gap:10}}>
        <div style={{display:'flex',gap:10,flexWrap:'wrap',alignItems:'end'}}>
          <label className="sm" style={{fontWeight:700}}>المصدر<select value={f.source} onChange={e=>setF({...f,source:e.target.value})}>{['تدقيق داخلي','تدقيق خارجي','شكوى','مراجعة إدارة','عملية/خدمة','ملاحظة'].map(x=><option key={x}>{x}</option>)}</select></label>
          <label className="sm" style={{fontWeight:700}}>التصنيف<select value={f.nc_type} onChange={e=>setF({...f,nc_type:e.target.value})}>{['NC رئيسية','NC بسيطة','OFI'].map(x=><option key={x}>{x}</option>)}</select></label>
          <ScopePicker label="الجهة/النطاق *" value={f.unit_name} onChange={v=>setF({...f,unit_name:v})} units={units} colleges={colleges} adminUnits={adminUnits} />
        </div>
        <div className="row-form">
          <input placeholder="البند/المعيار" value={f.clause} onChange={e=>setF({...f,clause:e.target.value})} style={{width:150}} />
          <input placeholder="وصف المشكلة/عدم المطابقة *" required value={f.problem} onChange={e=>setF({...f,problem:e.target.value})} style={{minWidth:240,flex:1}} />
          <input placeholder="المسؤول" value={f.owner} onChange={e=>setF({...f,owner:e.target.value})} />
          <input type="date" value={f.due_date} onChange={e=>setF({...f,due_date:e.target.value})} />
          <button className="primary">إنشاء CAPA</button>
        </div>
      </form>
      {msg && <p className="sub" style={{color:msg.startsWith('✅')?'var(--ok)':'var(--bad)'}}>{msg}</p>}
    </section>
    <div className="filter-panel"><div className="filter-row"><input className="filter-input" placeholder="بحث بالمرجع/الجهة/البند/الحالة..." value={q} onChange={e=>setQ(e.target.value)} /><span className="sm" style={{color:'var(--muted)'}}>المعروض: {filtered.length}</span></div></div>
    <table className="tbl"><thead><tr><th>المرجع</th><th>المصدر/النوع</th><th>الجهة/البند</th><th>المشكلة</th><th>المسؤول/الموعد</th><th>الحالة</th><th>إجراء</th></tr></thead>
      <tbody>{filtered.map(c=><tr key={c.id}>
        <td><code>{c.ref}</code></td>
        <td><div className="sm">{c.source}</div><span className={`chip ${c.nc_type==='NC رئيسية'?'bad':c.nc_type==='OFI'?'warn':'scan'}`}>{c.nc_type}</span></td>
        <td><b>{c.unit_name||'—'}</b><div className="sm">{c.clause||''}</div></td>
        <td className="sm" style={{maxWidth:260}}>{c.problem}</td>
        <td className="sm">
          {c.owner||'—'}
          <div style={c.overdue ? { color: 'var(--bad)', fontWeight: 700 } : undefined}>
            {c.due_date||''} {c.overdue ? ' (متأخر)' : ''}
          </div>
        </td>
        <td><span className={`chip ${c.status==='مغلق'?'ok':c.status==='تحقق الفاعلية'?'scan':'warn'}`}>{c.status}</span></td>
        <td style={{whiteSpace:'nowrap'}}><button className="mini" onClick={()=>setEdit({...c})}>فتح</button> <button className="mini red" onClick={async()=>{if(!confirm('حذف سجل CAPA؟')) return; await api(`/admin/capas/${c.id}`,{method:'DELETE'}); load();}}>حذف</button></td>
      </tr>)}{filtered.length===0 && <tr><td colSpan={7} style={{textAlign:'center',padding:20,color:'#888'}}>لا توجد سجلات CAPA.</td></tr>}</tbody></table>
    {edit && <div className="modal" role="dialog" aria-modal="true" onClick={()=>setEdit(null)}><div className="box wide" onClick={e=>e.stopPropagation()}>
      <header className="std-head"><div><h3>🛠️ {edit.ref}</h3><div className="sm" style={{color:'var(--muted)'}}>{edit.source} · {edit.nc_type}</div></div><button className="mini" onClick={()=>setEdit(null)}>إغلاق ✕</button></header>
      <div className="grid-2" style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10}}>
        <label className="sm">الحالة<select value={edit.status} onChange={e=>setEdit({...edit,status:e.target.value})}>{CAPA_STATUS_LIST.map(x=><option key={x}>{x}</option>)}</select></label>
        <label className="sm">المسؤول<input value={edit.owner} onChange={e=>setEdit({...edit,owner:e.target.value})} /></label>
        <label className="sm">الموعد<input type="date" value={edit.due_date||''} onChange={e=>setEdit({...edit,due_date:e.target.value})} /></label>
        <label className="sm">البند/المعيار<input value={edit.clause} onChange={e=>setEdit({...edit,clause:e.target.value})} /></label>
      </div>
      {[
        ['problem','وصف عدم المطابقة/المشكلة'],['containment','احتواء فوري / إجراء مؤقت'],
        ['root_cause','تحليل السبب الجذري * (إلزامي للإغلاق)'],['corrective_action','الإجراء التصحيحي/الوقائي * (إلزامي للإغلاق)'],
        ['evidence','دليل التنفيذ * (إلزامي للإغلاق)'],['effectiveness','تحقق الفاعلية قبل الإغلاق * (إلزامي للإغلاق)'],
      ].map(([k,label])=> <label key={k} className="sm" style={{display:'block',marginTop:8}}>{label}<textarea style={{width:'100%',minHeight:58}} value={(edit as any)[k]||''} onChange={e=>setEdit({...edit,[k]:e.target.value} as any)} /></label>)}
      <div style={{display:'flex',gap:8,marginTop:12}}><button className="primary" onClick={saveEdit}>حفظ CAPA</button><button className="mini" onClick={()=>setEdit(null)}>إلغاء</button></div>
    </div></div>}
  </div>;
}

/* ---------- سجل الأمان والأثر التدقيقي والنسخ الاحتياطية ---------- */
function AuditLogPanel() {
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [backups, setBackups] = useState<{ name: string; size_kb: number; mtime: string }[]>([]);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    api<AuditLogRow[]>('/admin/audit-log?limit=250').then(setLogs).catch((e) => setMsg(e.message || 'تعذر تحميل السجل'));
    api<{ name: string; size_kb: number; mtime: string }[]>('/admin/backups').then(setBackups).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const triggerBackup = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await api<{ ok: boolean; path: string }>('/admin/backup', { method: 'POST' });
      await load();
      setMsg(`✅ تم إنشاء نسخة احتياطية آمنة لقاعدة البيانات (${r.path})`);
    } catch (e: any) {
      setMsg('❌ ' + (e.message || 'تعذر أخذ النسخة الاحتياطية'));
    } finally {
      setBusy(false);
    }
  };

  const filtered = logs.filter((l) => !q.trim() || [l.actor_name, l.action, l.entity, l.entity_id, l.detail, l.ip].join(' ').toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div>
      <section className="card">
        <div className="card-head">
          <div>
            <h3 style={{ margin: 0 }}>💾 النسخ الاحتياطية لقاعدة البيانات (SQLite Online Backup)</h3>
            <p className="sm" style={{ color: 'var(--muted)', margin: '2px 0 0' }}>
              يحتفظ النظام بآخر 14 نسخة احتياطية تلقائية ويدوية متوافقة مع وضع WAL.
            </p>
          </div>
          <button className="primary" disabled={busy} onClick={() => void triggerBackup()}>
            {busy ? '⏳ جارٍ النسخ...' : '➕ إنشاء نسخة احتياطية الآن'}
          </button>
        </div>
        {msg && <p className="sub">{msg}</p>}
        {backups.length > 0 && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            {backups.slice(0, 6).map((b) => (
              <span key={b.name} className="chip scan" title={b.mtime}>
                🗄️ {b.name} ({b.size_kb} KB)
              </span>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h3 style={{ margin: 0 }}>📜 سجل الأثر التدقيقي والعمليات الإدارية (ISO Audit Trail)</h3>
          <button className="mini" onClick={load}>🔄 تحديث</button>
        </div>
        <div className="filter-panel">
          <div className="filter-row">
            <input
              className="filter-input"
              placeholder="بحث بالمستخدم أو العملية أو الكيان أو التفاصيل..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <span className="sm">المعروض: {filtered.length}</span>
          </div>
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>التوقيت</th>
                <th>المستخدم</th>
                <th>العملية</th>
                <th>الكيان</th>
                <th>التفاصيل</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((l) => (
                <tr key={l.id}>
                  <td className="sm" style={{ whiteSpace: 'nowrap' }}>{new Date(l.at).toLocaleString('ar')}</td>
                  <td><b>{l.actor_name || '—'}</b></td>
                  <td><code>{l.action}</code></td>
                  <td className="sm">{l.entity} {l.entity_id ? `#${l.entity_id}` : ''}</td>
                  <td className="sm">{l.detail}</td>
                  <td className="sm"><code>{l.ip}</code></td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 20, color: '#888' }}>لا توجد سجلات مطابقة.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/* ---------- إدارة المعايير ---------- */
function Standards() {
  const [rows, setRows] = useState<AdminStandard[]>([]);
  const [f, setF] = useState({
    code: '',
    title: '',
    section: 'مشترك',
    evidence: '',
    keywords: '',
    approval: false,
  });
  const [editId, setEditId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState({
    code: '',
    title: '',
    section: 'مشترك',
    evidence: '',
    keywords: '',
    approval: false,
  });
  const [msg, setMsg] = useState('');
  const [search, setSearch] = useState('');
  const [secFilter, setSecFilter] = useState<string>('ALL');

  const load = () => api<AdminStandard[]>('/admin/standards').then(setRows);
  useEffect(() => { load(); }, []);

  const parseKeywords = (raw: string) =>
    raw.split(/[،,]/).map((s) => s.trim()).filter(Boolean);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      await api('/admin/standards', {
        json: {
          ...f,
          keywords: parseKeywords(f.keywords),
        },
      });
      setF({ code: '', title: '', section: 'مشترك', evidence: '', keywords: '', approval: false });
      await load();
      setMsg('✅ أُضيف المعيار بنجاح وتم ربطه بالجهات المعنية');
    } catch (e: any) {
      setMsg('❌ ' + (e.message || 'فشل إضافة المعيار'));
    }
  };

  const startEdit = (r: AdminStandard) => {
    setEditId(r.id);
    setEditForm({
      code: r.code,
      title: r.title,
      section: r.section || 'مشترك',
      evidence: r.evidence || '',
      keywords: (r.keywords || []).join('، '),
      approval: Boolean(r.approval),
    });
    setMsg('');
  };

  const cancelEdit = () => {
    setEditId(null);
  };

  const saveEdit = async (sid: number) => {
    setMsg('');
    try {
      await api(`/admin/standard/${sid}`, {
        method: 'PUT',
        json: {
          ...editForm,
          keywords: parseKeywords(editForm.keywords),
        },
      });
      setEditId(null);
      await load();
      setMsg('✅ تم حفظ تعديلات المعيار بنجاح');
    } catch (e: any) {
      setMsg('❌ ' + (e.message || 'فشل تعديل المعيار'));
    }
  };

  const del = async (id: number) => {
    if (!confirm('حذف المعيار؟')) return;
    setMsg('');
    try {
      await api('/admin/standard/' + id, { method: 'DELETE' });
      if (editId === id) setEditId(null);
      await load();
      setMsg('✅ تم حذف المعيار');
    } catch (e: any) {
      setMsg('❌ ' + (e.message || 'فشل حذف المعيار'));
    }
  };

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (secFilter !== 'ALL' && r.section !== secFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const kw = (r.keywords || []).join(' ').toLowerCase();
        if (
          !r.code.toLowerCase().includes(q) &&
          !r.title.toLowerCase().includes(q) &&
          !(r.evidence || '').toLowerCase().includes(q) &&
          !kw.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [rows, secFilter, search]);

  return (
    <div>
      <section className="card">
        <div className="card-head" style={{ marginBottom: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>📚 مكتبة المعايير المعتمدة (يمكن الإضافة والتعديل)</h3>
            <p className="sub" style={{ margin: '4px 0 0' }}>
              إدارة بنود ومعايير ISO 21001:2025 المعتمدة، وتعديل الأدلة المطلوبة ومفاهيم الفحص الآلي واشتراطات الاعتماد الرسمي.
            </p>
          </div>
          <span className="count-pill">إجمالي البنود: {rows.length}</span>
        </div>

        <div className="filter-panel" style={{ marginBottom: 12 }}>
          <div className="filter-row">
            <input
              className="filter-input"
              placeholder="🔍 بحث برمز البند أو العنوان أو الدليل أو مفاهيم الفحص..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="sort-select"
              value={secFilter}
              onChange={(e) => setSecFilter(e.target.value)}
            >
              <option value="ALL">جميع الأقسام ({rows.length})</option>
              <option value="مشترك">مشترك</option>
              {SECTIONS.map((sec) => (
                <option key={sec} value={sec}>{sec}</option>
              ))}
            </select>
            {(search || secFilter !== 'ALL') && (
              <button
                type="button"
                className="btn-clear"
                onClick={() => { setSearch(''); setSecFilter('ALL'); }}
              >
                ✖ مسح الفلتر
              </button>
            )}
            <span className="sm">المعروض: <b>{filtered.length}</b> من {rows.length}</span>
          </div>
        </div>

        {msg && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: 10,
              marginBottom: 12,
              fontWeight: 700,
              fontSize: 13,
              background: msg.startsWith('✅') ? '#ecfdf5' : '#fef2f2',
              color: msg.startsWith('✅') ? '#065f46' : '#991b1b',
              border: `1px solid ${msg.startsWith('✅') ? '#a7f3d0' : '#fecaca'}`,
            }}
          >
            {msg}
          </div>
        )}

        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th style={{ width: 95 }}>رمز</th>
                <th style={{ width: 130 }}>القسم</th>
                <th style={{ minWidth: 185 }}>البند</th>
                <th style={{ minWidth: 210 }}>الأدلة المطلوبة</th>
                <th style={{ minWidth: 210 }}>مفاهيم الفحص الآلي</th>
                <th style={{ width: 85 }}>اعتماد</th>
                <th style={{ width: 155 }}>إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const isEditing = editId === r.id;
                if (isEditing) {
                  return (
                    <tr key={r.id} style={{ background: '#f0f7ff' }}>
                      <td>
                        <input
                          value={editForm.code}
                          onChange={(e) => setEditForm({ ...editForm, code: e.target.value })}
                          style={{ width: '100%', fontWeight: 800, padding: '6px 8px', borderRadius: 6, border: '1px solid #93c5fd' }}
                          placeholder="الرمز"
                        />
                      </td>
                      <td>
                        <select
                          value={editForm.section}
                          onChange={(e) => setEditForm({ ...editForm, section: e.target.value })}
                          style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid #93c5fd' }}
                        >
                          <option value="مشترك">مشترك</option>
                          {SECTIONS.map((s) => (
                            <option key={s} value={s}>{s}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          value={editForm.title}
                          onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                          style={{ width: '100%', fontWeight: 700, padding: '6px 8px', borderRadius: 6, border: '1px solid #93c5fd' }}
                          placeholder="عنوان البند"
                        />
                      </td>
                      <td>
                        <input
                          value={editForm.evidence}
                          onChange={(e) => setEditForm({ ...editForm, evidence: e.target.value })}
                          style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid #93c5fd' }}
                          placeholder="الأدلة المطلوبة"
                        />
                      </td>
                      <td>
                        <input
                          value={editForm.keywords}
                          onChange={(e) => setEditForm({ ...editForm, keywords: e.target.value })}
                          style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid #93c5fd' }}
                          placeholder="مفاهيم الفحص مفصولة بـ'،'"
                        />
                      </td>
                      <td className="num">
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
                          <input
                            type="checkbox"
                            checked={editForm.approval}
                            onChange={(e) => setEditForm({ ...editForm, approval: e.target.checked })}
                          />
                          نعم
                        </label>
                      </td>
                      <td>
                        <div className="actions-cell">
                          <button
                            type="button"
                            className="mini"
                            style={{ background: '#059669', color: '#fff', fontWeight: 800 }}
                            onClick={() => saveEdit(r.id)}
                          >
                            💾 حفظ
                          </button>
                          <button
                            type="button"
                            className="mini"
                            style={{ background: '#e2e8f0', color: '#1e293b' }}
                            onClick={cancelEdit}
                          >
                            إلغاء
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                }
                return (
                  <tr key={r.id}>
                    <td><code>{r.code}</code></td>
                    <td><span className="sec-badge">{r.section}</span></td>
                    <td><b>{r.title}</b></td>
                    <td className="sm">{r.evidence || '—'}</td>
                    <td className="sm">{(r.keywords || []).join('، ') || '—'}</td>
                    <td className="num">{r.approval ? 'نعم' : '—'}</td>
                    <td>
                      <div className="actions-cell">
                        <button
                          type="button"
                          className="mini edit"
                          onClick={() => startEdit(r)}
                        >
                          ✏️ تعديل
                        </button>
                        <button
                          type="button"
                          className="mini red"
                          onClick={() => del(r.id)}
                        >
                          🗑️ حذف
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 20, color: '#64748b' }}>
                    لا توجد معايير مطابقة لمعايير البحث الحالية.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h3>➕ إضافة معيار</h3>
        <form className="row-form" onSubmit={add}>
          <input placeholder="رمز (مثال: كليات-05)" value={f.code} required
            onChange={(e) => setF({ ...f, code: e.target.value })} />
          <input placeholder="عنوان البند" value={f.title} required
            onChange={(e) => setF({ ...f, title: e.target.value })} />
          <select value={f.section}
            onChange={(e) => setF({ ...f, section: e.target.value })}>
            <option>مشترك</option>
            {SECTIONS.map((s) => <option key={s}>{s}</option>)}
          </select>
          <input placeholder="الأدلة المطلوبة" value={f.evidence}
            onChange={(e) => setF({ ...f, evidence: e.target.value })} />
          <input placeholder="مفاهيم الفحص مفصولة بـ'،'" value={f.keywords}
            onChange={(e) => setF({ ...f, keywords: e.target.value })} />
          <label className="chk">
            <input type="checkbox" checked={f.approval}
              onChange={(e) => setF({ ...f, approval: e.target.checked })} />
            يحتاج قرار اعتماد
          </label>
          <button className="primary">إضافة</button>
        </form>
      </section>
    </div>
  );
}
