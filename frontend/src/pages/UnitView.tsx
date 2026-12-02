import { useEffect, useMemo, useRef, useState } from 'react';
import { api, openAuthenticatedUrl, uploadFile } from '../api';
import type { AuditCycleRow, CapaRecord, MyStandardsResp, StandardRow } from '../types';

export type StatusKey = 'مطابق' | 'ملاحظات' | 'غير مطابق' | 'غير مقروء' | 'no_evidence';

export const STATUS_ORDER: { key: StatusKey; label: string; color: string }[] = [
  { key: 'مطابق', label: 'مطابق', color: '#16a34a' },
  { key: 'ملاحظات', label: 'ملاحظات', color: '#f59e0b' },
  { key: 'غير مطابق', label: 'غير مطابق', color: '#dc2626' },
  { key: 'no_evidence', label: 'بدون دليل', color: '#94a3b8' },
];

const MAX_UPLOAD_MB = 25;

export function normalizeStatus(s: string | null): StatusKey {
  if (s === 'مطابق' || s === 'ملاحظات' || s === 'غير مطابق' || s === 'غير مقروء') return s;
  return 'no_evidence';
}

function parseEvidenceItems(evidence?: string | null): string[] {
  if (!evidence) return [];
  return evidence
    .split(/[،,\n؛;]+/)
    .map((s) => s.replace(/^[\s\-•*\u2022]+/, '').trim())
    .filter(Boolean);
}

function EvidenceGuide({ evidence }: { evidence?: string | null }) {
  const items = parseEvidenceItems(evidence);
  if (items.length === 0) return null;
  return (
    <div className="evidence-guide" aria-label="الأدلة والشواهد المطلوبة">
      <div className="evidence-guide-head">
        <div>
          <div className="evidence-guide-title">📌 الأدلة والشواهد المطلوبة لهذا المعيار</div>
          <div className="evidence-guide-sub">جهّز الشواهد التالية بشكل واضح ومفهوم؛ يفضّل أن يكون كل شاهد موثقًا ومعتمدًا وحديثًا.</div>
        </div>
        <span className="evidence-guide-count">{items.length} شواهد</span>
      </div>
      <ul className="evidence-guide-list">
        {items.map((item, i) => (
          <li key={`${i}-${item}`} className="evidence-guide-item">
            <span className="evidence-guide-num">{i + 1}</span>
            <span className="evidence-guide-text">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- تصنيف حيثيات التقييم (لغة ISO 19011) ---------- */
type ReasonKind = 'verdicts' | 'found' | 'gaps' | 'actions' | 'notes';

const REASON_PATTERNS: Array<[RegExp, ReasonKind]> = [
  [/^[^\p{L}\p{N}]*(?:حكم التدقيق|حكم المدقق|تقييم معتمد)\s*:/u, 'verdicts'],
  [/^[^\p{L}\p{N}]*(?:الأدلة الموضوعية المتحققة|الأدلة الموضوعية|شواهد وأدلة وُجدت|شواهد|أدلة)\s*:/u, 'found'],
  [/^[^\p{L}\p{N}]*(?:حالات عدم المطابقة والفجوات|حالات عدم المطابقة|فجوات ونواقص|فجوات|قصور في[^:]{0,40})\s*:/u, 'gaps'],
  [/^[^\p{L}\p{N}]*(?:الإجراء التصحيحي المطلوب|طلب إجراء تصحيحي(?:\s*\(CAR\))?|إجراء تصحيحي)\s*:/u, 'actions'],
];

function classifyReason(raw: string): { kind: ReasonKind; text: string } {
  const s = (raw || '').trim();
  for (const [re, kind] of REASON_PATTERNS) {
    const m = s.match(re);
    if (m) return { kind, text: s.slice(m[0].length).trim() };
  }
  return { kind: 'notes', text: s };
}

export default function UnitView({
  tab,
  onTabChange,
  selectedId,
  onSelectId,
  statusFilter,
  onStatusFilterChange,
  onStandardsLoaded,
  cycle,
}: {
  tab: 'workspace' | 'capas' | 'report';
  onTabChange?: (t: 'workspace' | 'capas' | 'report') => void;
  selectedId: number | null;
  onSelectId: (id: number | null) => void;
  statusFilter: StatusKey | 'all';
  onStatusFilterChange: (f: StatusKey | 'all') => void;
  onStandardsLoaded?: (rows: StandardRow[]) => void;
  cycle?: AuditCycleRow | null;
}) {
  const [data, setData] = useState<MyStandardsResp | null>(null);
  const [capas, setCapas] = useState<CapaRecord[]>([]);
  const [uploading, setUploading] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [err, setErr] = useState('');

  const cycleId = cycle?.id || null;
  const activeCycle = data?.cycle || cycle || null;
  const isCycleClosed = activeCycle?.status === 'مغلقة';

  const load = async () => {
    try {
      const qs = cycleId ? `?cycle_id=${cycleId}` : '';
      const r = await api<MyStandardsResp>(`/my/standards${qs}`);
      setData(r);
      onStandardsLoaded?.(r.standards);
      if (selectedId === null && r.standards.length) {
        const firstIncomplete = r.standards.find((s) => s.status !== 'مطابق');
        onSelectId((firstIncomplete || r.standards[0]).id);
      }
    } catch (e: any) {
      setErr(e.message || 'تعذر تحميل معايير الجهة');
    }
    try {
      const c = await api<CapaRecord[]>('/my/capas');
      setCapas(c);
    } catch {
      /* optional */
    }
  };

  useEffect(() => {
    void load();
  }, [cycleId]);

  const counts = useMemo(() => {
    const c: Record<StatusKey, number> = {
      'مطابق': 0,
      'ملاحظات': 0,
      'غير مطابق': 0,
      'غير مقروء': 0,
      'no_evidence': 0,
    };
    for (const s of data?.standards ?? []) c[normalizeStatus(s.status)]++;
    return c;
  }, [data]);

  const visibleStandards = useMemo(() => {
    const all = data?.standards ?? [];
    if (statusFilter === 'all') return all;
    return all.filter((s) => {
      const k = normalizeStatus(s.status);
      if (statusFilter === 'no_evidence') return k === 'no_evidence' || k === 'غير مقروء';
      return k === statusFilter;
    });
  }, [data, statusFilter]);

  const selected = useMemo(() => {
    const all = data?.standards ?? [];
    return all.find((s) => s.id === selectedId) || visibleStandards[0] || all[0] || null;
  }, [data, selectedId, visibleStandards]);

  if (!data) return <p className="pad">{err || 'جارٍ التحميل...'}</p>;

  const total = data.standards.length;
  const completedCount = counts['مطابق'];
  const notesCount = counts['ملاحظات'];
  const ncCount = counts['غير مطابق'] + counts['غير مقروء'];
  const missingCount = counts['no_evidence'];
  const uploadedFilesCount = data.standards.reduce((acc, s) => acc + (s.submissions?.length || (s.last_file ? 1 : 0)), 0);

  const onPick = async (stdId: number, files: FileList | null) => {
    if (!files || files.length === 0) return;
    const validFiles: File[] = [];
    for (const f of Array.from(files)) {
      const lower = f.name.toLowerCase();
      if (!lower.endsWith('.pdf') && !lower.endsWith('.docx')) {
        setErr(`نوع الملف غير مدعوم (${f.name}). يُقبل PDF أو DOCX فقط.`);
        return;
      }
      if (f.size > MAX_UPLOAD_MB * 1024 * 1024) {
        setErr(`حجم الملف (${f.name}) يتجاوز الحد المسموح (${MAX_UPLOAD_MB}MB).`);
        return;
      }
      validFiles.push(f);
    }
    setUploading(stdId);
    setErr('');
    try {
      for (const f of validFiles) {
        await uploadFile(stdId, f, cycleId);
      }
      await load();
    } catch (e: any) {
      setErr(e.message || 'تعذر رفع الدليل');
    } finally {
      setUploading(null);
    }
  };

  const onDeleteSub = async (subId: number, filename: string) => {
    if (!window.confirm(`هل تريد أرشفة/إلغاء الملف "${filename}" وإعادة احتساب التقييم؟ (سيُحفظ في سجل الأثر التدقيقي)`)) return;
    setDeleting(subId);
    setErr('');
    try {
      await api(`/submission/${subId}`, { method: 'DELETE' });
      await load();
    } catch (e: any) {
      setErr(e.message || 'فشل إلغاء الملف');
    } finally {
      setDeleting(null);
    }
  };

  const openReport = (pdf: boolean) => {
    const qs = cycleId ? `?cycle_id=${cycleId}` : '';
    const url = pdf ? `/api/my/report/pdf${qs}` : `/api/my/report${qs}`;
    void openAuthenticatedUrl(url, pdf);
  };

  const scrollToWorkspace = (filter?: StatusKey | 'all', pickId?: number) => {
    if (filter !== undefined) onStatusFilterChange(filter);
    if (pickId !== undefined) onSelectId(pickId);
    onTabChange?.('workspace');
    setTimeout(() => {
      const el = document.getElementById('unit-workspace');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  /* Pie chart geometry for status distribution */
  const pieEntries = STATUS_ORDER.map((s) => ({
    ...s,
    count: s.key === 'no_evidence' ? missingCount + counts['غير مقروء'] : counts[s.key],
  }));
  const pieTotal = Math.max(1, pieEntries.reduce((a, b) => a + b.count, 0));
  const R = 52;
  const C = 2 * Math.PI * R;
  let pieOffset = 0;

  /* Ring gauge geometry */
  const ringR = 54;
  const ringC = 2 * Math.PI * ringR;
  const ringFilled = (Math.min(100, Math.max(0, data.progress)) / 100) * ringC;

  /* Next priority standards (incomplete) */
  const priorityStandards = data.standards
    .filter((s) => s.status !== 'مطابق')
    .slice(0, 4);

  const openCapasList = capas.filter((c) => c.status !== 'مغلق');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* ==================== الصف 1: بطاقات المؤشرات الرئيسية ==================== */}
      <section className="kpi-grid">
        <div
          className="kpi-card kpi-blue"
          style={{ cursor: 'pointer' }}
          onClick={() => scrollToWorkspace('all')}
          title="عرض جميع المعايير المخصصة للجهة"
        >
          <div>
            <div className="kpi-label">نسبة الامتثال العام</div>
            <div className="kpi-value">{data.progress}%</div>
            <div className="kpi-sub">{data.unit} · {total} معياراً</div>
          </div>
          <div className="kpi-icon">
            <svg width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path d="M12 20V10" /><path d="M18 20V4" /><path d="M6 20v-4" />
            </svg>
          </div>
        </div>

        <div
          className="kpi-card kpi-green"
          style={{ cursor: 'pointer' }}
          onClick={() => scrollToWorkspace('مطابق')}
          title="تصفية المعايير المطابقة"
        >
          <div>
            <div className="kpi-label">معايير مطابقة</div>
            <div className="kpi-value">{completedCount}</div>
            <div className="kpi-sub">من أصل {total} معيار ({uploadedFilesCount} ملف مرفوع)</div>
          </div>
          <div className="kpi-icon">
            <svg width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </div>
        </div>

        <div
          className="kpi-card kpi-amber"
          style={{ cursor: 'pointer' }}
          onClick={() => scrollToWorkspace(notesCount > 0 ? 'ملاحظات' : 'no_evidence')}
          title="تصفية المعايير ذات الملاحظات أو بانتظار دليل"
        >
          <div>
            <div className="kpi-label">ملاحظات وبانتظار دليل</div>
            <div className="kpi-value">{notesCount + missingCount}</div>
            <div className="kpi-sub">{notesCount} ملاحظات · {missingCount} بدون دليل</div>
          </div>
          <div className="kpi-icon">
            <svg width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </div>
        </div>

        <div
          className="kpi-card kpi-purple"
          style={{ cursor: 'pointer' }}
          onClick={() => {
            if (openCapasList.length > 0) onTabChange?.('capas');
            else scrollToWorkspace(ncCount > 0 ? 'غير مطابق' : 'all');
          }}
          title="عرض حالات عدم المطابقة وإجراءات CAPA"
        >
          <div>
            <div className="kpi-label">عدم مطابقة / CAPA</div>
            <div className="kpi-value">{ncCount} / {openCapasList.length}</div>
            <div className="kpi-sub">{ncCount} معيار غير مطابق · {openCapasList.length} CAPA مفتوح</div>
          </div>
          <div className="kpi-icon">
            <svg width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </div>
        </div>
      </section>

      {err && <p className="err" style={{ margin: 0 }}>{err}</p>}

      {tab === 'capas' ? (
        <UnitCapasPanel capas={capas} onUpdated={load} onBackToWorkspace={() => onTabChange?.('workspace')} />
      ) : tab === 'report' ? (
        <>
          <section className="card" style={{ marginTop: 0 }}>
            <div className="card-head">
              <div>
                <h3>📄 التقرير النهائي الرسمي للجهة (A4 / PDF)</h3>
                <p className="sm" style={{ margin: '2px 0 0' }}>
                  تقرير تدقيق شامل يتضمن الغلاف الرسمي، ملخص المطابقة، جدول بنود المعيار مع الشواهد والـ CAR، وحقول التواقيع والاعتماد.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button className="primary" onClick={() => openReport(false)}>
                  🖨️ معاينة التقرير الكامل (A4)
                </button>
                <button className="btn-guide-outline" onClick={() => openReport(true)}>
                  ⬇ تنزيل نسخة PDF معتمدة
                </button>
              </div>
            </div>

            {data.summary && (
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
                <span className="chip scan">وثائق الجهة المعتمدة: {data.summary.docs_count}</span>
                <span className={`chip ${openCapasList.length ? 'bad' : 'ok'}`}>
                  إجراءات CAPA المفتوحة: {openCapasList.length}
                </span>
                <span className="chip warn">نتائج التدقيق المسجلة: {data.summary.findings.length}</span>
              </div>
            )}
          </section>

          <section className="card" style={{ marginTop: 0 }}>
            <div className="card-head">
              <h3>📋 ملخص نتائج بنود المعيار ({total} بند)</h3>
              <button className="mini primary" onClick={() => onTabChange?.('workspace')}>
                العودة إلى ساحة رفع الأدلة ←
              </button>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th style={{ width: '90px' }}>الرمز</th>
                    <th>عنوان البند</th>
                    <th style={{ width: '110px' }}>القسم</th>
                    <th style={{ width: '130px' }}>الحالة</th>
                    <th style={{ width: '95px', textAlign: 'center' }}>الدرجة</th>
                    <th>آخر ملف مرفوع</th>
                    <th style={{ width: '130px' }}>إجراء</th>
                  </tr>
                </thead>
                <tbody>
                  {data.standards.map((st) => (
                    <tr key={st.id}>
                      <td><code>{st.code}</code></td>
                      <td><b>{st.title}</b></td>
                      <td><span className="sec">{st.section}</span></td>
                      <td><StatusChip status={st.status} /></td>
                      <td className="num" style={{ textAlign: 'center', fontWeight: 800 }}>
                        {st.score != null ? `${st.score}%` : '—'}
                      </td>
                      <td className="sm">{st.last_file || '— لم يُرفع بعد'}</td>
                      <td>
                        <button
                          className="mini primary"
                          onClick={() => scrollToWorkspace('all', st.id)}
                        >
                          فتح البند
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          {/* ==================== الصف 2: الرسوم التحليلية + مؤشر الجاهزية ==================== */}
          <section className="dash-mid-grid">
            <div className="dash-panel">
              <div className="dash-panel-head">
                <h3 className="dash-panel-title">
                  <span className="dash-panel-icon">
                    <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                      <path d="M21.21 15.89A10 10 0 1 1 8 2.83" /><path d="M22 12A10 10 0 0 0 12 2v10z" />
                    </svg>
                  </span>
                  توزيع حالات المعايير
                </h3>
                <span className="sm">{total} معيار</span>
              </div>

              <div className="zu-pie-layout">
                <svg className="zu-pie-svg" viewBox="0 0 140 140">
                  <circle cx="70" cy="70" r={R} fill="none" stroke="#eef3f9" strokeWidth="26" />
                  {pieEntries.map((e) => {
                    if (!e.count) return null;
                    const len = (e.count / pieTotal) * C;
                    const seg = (
                      <circle
                        key={e.key}
                        cx="70"
                        cy="70"
                        r={R}
                        fill="none"
                        stroke={e.color}
                        strokeWidth="26"
                        strokeDasharray={`${len} ${C - len}`}
                        strokeDashoffset={-pieOffset}
                        transform="rotate(-90 70 70)"
                      />
                    );
                    pieOffset += len;
                    return seg;
                  })}
                  <circle cx="70" cy="70" r="34" fill="#fff" />
                  <text x="70" y="68" textAnchor="middle" fill="#0c2d59" fontSize="18" fontWeight="900" fontFamily="Cairo, sans-serif">
                    {data.progress}%
                  </text>
                  <text x="70" y="84" textAnchor="middle" fill="#64748b" fontSize="9.5" fontWeight="700" fontFamily="Cairo, sans-serif">
                    الإنجاز العام
                  </text>
                </svg>

                <div className="zu-pie-legend">
                  {pieEntries.map((e) => {
                    const pct = Math.round((e.count / pieTotal) * 100);
                    return (
                      <div
                        key={e.key}
                        className="zu-pie-legend-row"
                        style={{ cursor: 'pointer' }}
                        onClick={() => scrollToWorkspace(statusFilter === e.key ? 'all' : e.key)}
                        title={`تصفية حسب: ${e.label}`}
                      >
                        <span className="zu-pie-swatch" style={{ background: e.color }} />
                        <span>{e.label}</span>
                        <span className="zu-pie-pct">{e.count} ({pct}%)</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="dash-panel">
              <div className="dash-panel-head">
                <h3 className="dash-panel-title">
                  <span className="dash-panel-icon">
                    <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                    </svg>
                  </span>
                  مؤشر جاهزية التدقيق والتقارير الرسمية
                </h3>
                <span className={`chip ${data.progress >= 80 && ncCount === 0 && missingCount === 0 ? 'ok' : data.progress >= 50 ? 'warn' : 'bad'}`}>
                  {data.progress >= 80 && ncCount === 0 && missingCount === 0
                    ? 'جاهز للاعتماد'
                    : data.progress >= 50
                    ? 'جاهز جزئياً'
                    : 'غير جاهز بعد'}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '18px', flexWrap: 'wrap', marginTop: '4px' }}>
                <svg width="128" height="128" viewBox="0 0 140 140" style={{ flexShrink: 0 }}>
                  <circle cx="70" cy="70" r={ringR} fill="none" stroke="#e9eff7" strokeWidth="14" />
                  <circle
                    cx="70"
                    cy="70"
                    r={ringR}
                    fill="none"
                    stroke={data.progress >= 80 ? '#16a34a' : data.progress >= 50 ? '#1b6fc7' : '#f59e0b'}
                    strokeWidth="14"
                    strokeLinecap="round"
                    strokeDasharray={`${ringFilled} ${ringC - ringFilled}`}
                    transform="rotate(-90 70 70)"
                  />
                  <text x="70" y="68" textAnchor="middle" fill="#0c2d59" fontSize="22" fontWeight="900" fontFamily="Cairo, sans-serif">
                    {data.progress}%
                  </text>
                  <text x="70" y="86" textAnchor="middle" fill="#64748b" fontSize="10" fontWeight="700" fontFamily="Cairo, sans-serif">
                    {completedCount}/{total} مكتمل
                  </text>
                </svg>

                <div style={{ flex: 1, minWidth: '220px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <p className="sm" style={{ margin: 0, color: '#334155', lineHeight: 1.6 }}>
                    يُحتسب التقدم آلياً بناءً على تقييم الأدلة المرفوعة لكل بند ومراجعة شعبة الأيزو والاعتماد الأكاديمي.
                  </p>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button type="button" className="primary" onClick={() => openReport(false)}>
                      📄 عرض التقرير الرسمي (A4)
                    </button>
                    <button type="button" className="btn-guide-outline" onClick={() => openReport(true)}>
                      ⬇ تنزيل PDF معتمد
                    </button>
                    {openCapasList.length > 0 && (
                      <button type="button" className="mini red" onClick={() => onTabChange?.('capas')}>
                        🛠️ متابعة CAPA ({openCapasList.length})
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="dash-panel">
              <div className="dash-panel-head">
                <h3 className="dash-panel-title">
                  <span className="dash-panel-icon" style={{ color: '#dc2626' }}>
                    <svg width="18" height="18" fill="currentColor" viewBox="0 0 24 24">
                      <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" />
                    </svg>
                  </span>
                  أولويات الاستكمال
                </h3>
                <span className="sm">انقر للانتقال للبند</span>
              </div>

              <div className="zu-challenge-list">
                {priorityStandards.length === 0 ? (
                  <div className="zu-challenge-item">
                    <span className="zu-challenge-dot ok">✓</span>
                    <span>جميع المعايير مطابقة بالكامل — جاهزية مكتملة</span>
                  </div>
                ) : (
                  priorityStandards.map((st) => {
                    const stKey = normalizeStatus(st.status);
                    const dotCls = stKey === 'غير مطابق' ? 'bad' : stKey === 'ملاحظات' ? 'warn' : 'info';
                    return (
                      <div
                        key={st.id}
                        className="zu-challenge-item"
                        style={{ cursor: 'pointer' }}
                        onClick={() => scrollToWorkspace('all', st.id)}
                      >
                        <span className={`zu-challenge-dot ${dotCls}`}>
                          {stKey === 'غير مطابق' ? '!' : stKey === 'ملاحظات' ? '⏱' : '←'}
                        </span>
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <b>{st.code}</b> — {st.title}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </section>

          {/* ==================== الصف 3: ساحة عمل المعيار المحدد ==================== */}
          <div className="unit-workspace single-pane" id="unit-workspace">
            <main className="std-detail">
              {statusFilter !== 'all' && (
                <div className="active-filter-bar">
                  <span>
                    🔍 التصفية النشطة في القائمة الجانبية:{' '}
                    <b>{STATUS_ORDER.find((s) => s.key === statusFilter)?.label || statusFilter}</b> ({visibleStandards.length} معيار)
                  </span>
                  <button
                    type="button"
                    className="mini"
                    onClick={() => onStatusFilterChange('all')}
                  >
                    إلغاء التصفية وعرض جميع المعايير ({total})
                  </button>
                </div>
              )}

              {selected ? (
                <StandardDetail
                  key={`${selected.id}-${cycleId || 'cur'}`}
                  standard={selected}
                  cycle={activeCycle}
                  isCycleClosed={!!isCycleClosed}
                  index={data.standards.findIndex((s) => s.id === selected.id) + 1}
                  total={total}
                  uploading={uploading === selected.id}
                  deleting={deleting}
                  onPick={(files) => onPick(selected.id, files)}
                  onDeleteSub={onDeleteSub}
                  onPrev={() => {
                    const idx = visibleStandards.findIndex((s) => s.id === selected.id);
                    if (idx > 0) onSelectId(visibleStandards[idx - 1].id);
                  }}
                  onNext={() => {
                    const idx = visibleStandards.findIndex((s) => s.id === selected.id);
                    if (idx >= 0 && idx < visibleStandards.length - 1) onSelectId(visibleStandards[idx + 1].id);
                  }}
                />
              ) : (
                <div className="card">اختر معياراً من القائمة الجانبية اليمنى للبدء.</div>
              )}
            </main>
          </div>
        </>
      )}
    </div>
  );
}

/* ==================== لوحة متابعة الإجراءات التصحيحية (CAPA) للجهة ==================== */
function UnitCapasPanel({
  capas,
  onUpdated,
  onBackToWorkspace,
}: {
  capas: CapaRecord[];
  onUpdated: () => Promise<void>;
  onBackToWorkspace: () => void;
}) {
  const [edit, setEdit] = useState<CapaRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEdit(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    setBusy(true);
    setMsg('');
    try {
      await api(`/my/capas/${edit.id}`, {
        method: 'PUT',
        json: {
          containment: edit.containment,
          root_cause: edit.root_cause,
          corrective_action: edit.corrective_action,
          evidence: edit.evidence,
          owner: edit.owner,
          status: edit.status,
        },
      });
      setEdit(null);
      await onUpdated();
      setMsg('✅ تم حفظ خطة المعالجة وإرسالها لشعبة الأيزو');
    } catch (ex: any) {
      setMsg('❌ ' + (ex.message || 'تعذر حفظ الإجراء التصحيحي'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" style={{ marginTop: 0 }}>
      <div className="card-head">
        <div>
          <h3>🛠️ سجل الإجراءات التصحيحية وطلبات CAR الخاصة بالجهة (ISO 21001 — بند 10.2)</h3>
          <p className="sm" style={{ margin: '2px 0 0' }}>
            يمكن للجهة تعبئة الاحتواء الفوري، تحليل السبب الجذري، الإجراء التصحيحي، ودليل التنفيذ، ثم رفع الحالة إلى «تحقق الفاعلية» ليقوم مدقق الأيزو بالتحقق والإغلاق النهائي.
          </p>
        </div>
        <button className="mini primary" onClick={onBackToWorkspace}>
          العودة إلى ساحة المعايير ←
        </button>
      </div>

      {msg && <p className="sub" style={{ marginBottom: 10 }}>{msg}</p>}

      <div className="table-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>المرجع</th>
              <th>المصدر / التصنيف</th>
              <th>البند</th>
              <th>وصف عدم المطابقة</th>
              <th>المسؤول / الاستحقاق</th>
              <th>الحالة</th>
              <th>إجراء</th>
            </tr>
          </thead>
          <tbody>
            {capas.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: 24, color: '#64748b' }}>
                  ✓ لا توجد إجراءات تصحيحية (CAPA) مسجلة على الجهة حالياً.
                </td>
              </tr>
            ) : (
              capas.map((c) => (
                <tr key={c.id}>
                  <td><code>{c.ref}</code></td>
                  <td>
                    <div className="sm">{c.source}</div>
                    <span className={`chip ${c.nc_type === 'NC رئيسية' ? 'bad' : c.nc_type === 'OFI' ? 'warn' : 'scan'}`}>
                      {c.nc_type}
                    </span>
                  </td>
                  <td><code>{c.clause || '—'}</code></td>
                  <td className="sm" style={{ maxWidth: 280 }}>
                    <b>{c.problem}</b>
                    {c.root_cause && <div style={{ color: 'var(--muted)' }}>السبب الجذري: {c.root_cause}</div>}
                    {c.corrective_action && <div style={{ color: 'var(--ok)' }}>الإجراء: {c.corrective_action}</div>}
                  </td>
                  <td className="sm">
                    {c.owner || '—'}
                    {c.due_date && (
                      <div style={{ color: c.overdue ? 'var(--bad)' : 'var(--muted)', fontWeight: c.overdue ? 700 : 400 }}>
                        {c.due_date} {c.overdue ? ' (متأخر)' : ''}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className={`chip ${c.status === 'مغلق' ? 'ok' : c.status === 'تحقق الفاعلية' ? 'scan' : 'warn'}`}>
                      {c.status}
                    </span>
                  </td>
                  <td>
                    {c.status !== 'مغلق' ? (
                      <button className="mini primary" onClick={() => setEdit({ ...c })}>
                        ✏️ تعبئة المعالجة
                      </button>
                    ) : (
                      <span className="sm" style={{ color: 'var(--ok)', fontWeight: 700 }}>مغلق ومعتمد</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {edit && (
        <div className="modal" role="dialog" aria-modal="true" aria-label={`معالجة ${edit.ref}`} onClick={() => setEdit(null)}>
          <div className="box wide" onClick={(e) => e.stopPropagation()}>
            <header className="std-head">
              <div>
                <h3>🛠️ معالجة الإجراء التصحيحي {edit.ref}</h3>
                <div className="sm" style={{ color: 'var(--muted)' }}>
                  البند: {edit.clause || 'عام'} · التصنيف: {edit.nc_type}
                </div>
              </div>
              <button className="mini" onClick={() => setEdit(null)}>إغلاق ✕</button>
            </header>

            <div className="card" style={{ background: '#fef2f2', borderColor: '#fecaca', margin: '8px 0 12px' }}>
              <b style={{ color: '#991b1b', fontSize: '.85rem' }}>وصف عدم المطابقة:</b>
              <p className="sm" style={{ margin: '4px 0 0', color: '#7f1d1d' }}>{edit.problem}</p>
            </div>

            <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label className="sm" style={{ fontWeight: 700 }}>
                  المسؤول عن التنفيذ في الجهة
                  <input
                    value={edit.owner || ''}
                    onChange={(e) => setEdit({ ...edit, owner: e.target.value })}
                    placeholder="اسم المسؤول / اللجنة..."
                    style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginTop: 4 }}
                  />
                </label>
                <label className="sm" style={{ fontWeight: 700 }}>
                  مرحلة التنفيذ الحالية
                  <select
                    value={edit.status}
                    onChange={(e) => setEdit({ ...edit, status: e.target.value })}
                    style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginTop: 4 }}
                  >
                    {['مفتوح', 'تحليل السبب', 'خطة تصحيحية', 'قيد التنفيذ', 'تحقق الفاعلية'].map((x) => (
                      <option key={x} value={x}>{x}</option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="sm" style={{ fontWeight: 700 }}>
                1. الاحتواء الفوري / الإجراء المؤقت
                <textarea
                  rows={2}
                  value={edit.containment || ''}
                  onChange={(e) => setEdit({ ...edit, containment: e.target.value })}
                  placeholder="ما الذي تم عمله فوراً لمعالجة الأثر المباشر؟"
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginTop: 4 }}
                />
              </label>

              <label className="sm" style={{ fontWeight: 700 }}>
                2. تحليل السبب الجذري (Root Cause Analysis) *
                <textarea
                  rows={2}
                  required
                  value={edit.root_cause || ''}
                  onChange={(e) => setEdit({ ...edit, root_cause: e.target.value })}
                  placeholder="لماذا حدثت حالة عدم المطابقة؟ (السبب الجذري وليس العرض)"
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginTop: 4 }}
                />
              </label>

              <label className="sm" style={{ fontWeight: 700 }}>
                3. خطة الإجراء التصحيحي لمنع التكرار *
                <textarea
                  rows={2}
                  required
                  value={edit.corrective_action || ''}
                  onChange={(e) => setEdit({ ...edit, corrective_action: e.target.value })}
                  placeholder="الخطوات التصحيحية المتخذة لمنع تكرار المشكلة..."
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginTop: 4 }}
                />
              </label>

              <label className="sm" style={{ fontWeight: 700 }}>
                4. دليل التنفيذ المرفق / المرجع
                <textarea
                  rows={2}
                  value={edit.evidence || ''}
                  onChange={(e) => setEdit({ ...edit, evidence: e.target.value })}
                  placeholder="اذكر رقم الكتاب/المحضر أو اسم الدليل المرفوع في المعيار المرتبط..."
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginTop: 4 }}
                />
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                <button type="button" className="mini" onClick={() => setEdit(null)}>
                  إلغاء
                </button>
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? '⏳ جارٍ الحفظ...' : '💾 حفظ وإرسال لشعبة الأيزو'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}

/* ==================== تفاصيل المعيار المختار ==================== */
function StandardDetail({
  standard: st,
  cycle,
  isCycleClosed,
  index,
  total,
  uploading,
  deleting,
  onPick,
  onDeleteSub,
  onPrev,
  onNext,
}: {
  standard: StandardRow;
  cycle?: AuditCycleRow | null;
  isCycleClosed: boolean;
  index: number;
  total: number;
  uploading: boolean;
  deleting: number | null;
  onPick: (files: FileList | null) => void;
  onDeleteSub: (subId: number, filename: string) => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const subs = st.submissions || [];

  const grouped = useMemo(() => {
    const out: Record<ReasonKind, string[]> = {
      verdicts: [], found: [], gaps: [], actions: [], notes: [],
    };
    for (const r of st.reasons ?? []) {
      const c = classifyReason(r);
      out[c.kind].push(c.text);
    }
    return out;
  }, [st.reasons]);

  const isCompliant = st.status === 'مطابق';

  return (
    <article className={`std-card std-${statusKey(st.status)}`}>
      {/* شريط علوي: رقم البند والتنقل */}
      <div className="std-card-topbar">
        <div className="std-card-breadcrumb">
          <span className="code">{st.code}</span>
          <span className="sec">{st.section}</span>
          {st.approval && <span className="need">يتطلب قرار اعتماد رسمي</span>}
          {st.learned && (
            <span className="chip warn" title="تم تعديل هذا الحكم بناءً على مراجعة المدقق البشري في شعبة الأيزو">
              ⚖️ مراجعة مدقق معتمدة
            </span>
          )}
        </div>
        <div className="std-card-nav">
          <span className="sm">البند {index} من {total}</span>
          <button className="mini" onClick={onPrev} disabled={index <= 1}>→ السابق</button>
          <button className="mini" onClick={onNext} disabled={index >= total}>التالي ←</button>
        </div>
      </div>

      {/* عنوان المعيار والحالة الحالية */}
      <header className="std-card-header">
        <div>
          <h3>{st.title}</h3>
          <EvidenceGuide evidence={st.evidence} />
        </div>
        <div className="std-card-verdict">
          <StatusChip status={st.status} />
          {st.score !== null && (
            <div className="score-pill">
              <small>الدرجة</small>
              <b>{st.score}%</b>
            </div>
          )}
        </div>
      </header>

      {/* النماذج المعتمدة الخاصة بمعيار C2 */}
      {st.code === 'C2' && (
        <div className="templates-box">
          <div className="templates-head">
            <span>📥 النماذج الرسمية المعتمدة لهذا المعيار (قابلة للتنزيل والتعبئة المباشرة)</span>
            <span className="templates-badge">ISO 21001 · بند 8.5.5</span>
          </div>
          <div className="templates-grid">
            <a
              href="/api/templates/ZU-QP45F005-Paper-Exam-Form.docx/download"
              className="template-download-btn"
              title="تنزيل نموذج تقييم الأسئلة الامتحانية الورقية (Word)"
            >
              <span className="tpl-icon">📄</span>
              <span className="tpl-info">
                <b>نموذج تقييم الامتحان الورقي</b>
                <small>ZU/QP45F005 · Word (.docx)</small>
              </span>
              <span className="tpl-arrow">⬇</span>
            </a>

            <a
              href="/api/templates/ZU-QP45F006-Electronic-Exam-Form.docx/download"
              className="template-download-btn"
              title="تنزيل نموذج تقييم الأسئلة الامتحانية الإلكترونية (Word)"
            >
              <span className="tpl-icon">💻</span>
              <span className="tpl-info">
                <b>نموذج تقييم الامتحان الإلكتروني</b>
                <small>ZU/QP45F006 · Word (.docx)</small>
              </span>
              <span className="tpl-arrow">⬇</span>
            </a>

            <a
              href="/api/templates/ZU-QP45-Exam-Evaluation-Forms-EN.docx/download"
              className="template-download-btn"
              title="Download English Paper & Electronic Exam Evaluation Forms (Word)"
            >
              <span className="tpl-icon">🌐</span>
              <span className="tpl-info">
                <b>Exam Evaluation Forms (English)</b>
                <small>ZU/QP45F005 & F006 · Word (.docx)</small>
              </span>
              <span className="tpl-arrow">⬇</span>
            </a>
          </div>
        </div>
      )}

      {/* منطقة رفع الملفات وجدول الأدلة المرفوعة */}
      <section className="upload-panel">
        <div className="upload-panel-toolbar">
          <div className="upload-panel-info">
            <h4>
              📎 إدارة ملفات الأدلة والشواهد لهذا المعيار ({subs.length})
              {cycle && (
                <span className="cycle-pill-inline" title={`${cycle.start_date} إلى ${cycle.end_date}`}>
                  🗓️ {cycle.name} ({cycle.code})
                </span>
              )}
            </h4>
            <p className="sm">
              {isCycleClosed ? (
                <b style={{ color: '#991b1b' }}>
                  🔒 هذه الدورة التدقيقية مغلقة ومؤرشفة — الملفات المعروضة أدناه للقراءة والمعاينة التاريخية فقط.
                </b>
              ) : (
                <>
                  الصيغ المعتمدة: <b>PDF</b> أو <b>Word (.docx)</b> · الحد الأقصى <b>{MAX_UPLOAD_MB}MB</b> للملف — تُربط الملفات المرفوعة تلقائياً بالدورة المختارة أعلاه ويُعاد التقييم المجمّع فوراً.
                </>
              )}
            </p>
          </div>
          <div className="upload-panel-actions">
            <button
              type="button"
              className="btn-upload-add"
              disabled={uploading || isCycleClosed}
              onClick={() => !isCycleClosed && inputRef.current?.click()}
            >
              <span className="btn-upload-icon">{isCycleClosed ? '🔒' : uploading ? '⏳' : '➕'}</span>
              <span>
                {isCycleClosed
                  ? 'الدورة مغلقة (مؤرشفة)'
                  : uploading
                  ? 'جارٍ رفع وفحص الدليل...'
                  : 'إضافة / رفع ملف دليل'}
              </span>
            </button>
          </div>
        </div>

        {!isCycleClosed && (
          <div
            className={`dropzone ${dragging ? 'dragging' : ''} ${uploading ? 'busy' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              onPick(e.dataTransfer.files);
            }}
            onClick={() => !uploading && inputRef.current?.click()}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.docx"
              multiple
              hidden
              disabled={uploading || isCycleClosed}
              onChange={(e) => {
                onPick(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="dropzone-icon">{uploading ? '⏳' : '📤'}</div>
            <div className="dropzone-text">
              <b>
                {uploading
                  ? 'جارٍ رفع الملف وفحصه بالمدقق الخبير ISO 21001...'
                  : subs.length > 0
                  ? 'اسحب ملفات إضافية وأفلتها هنا، أو اضغط لاختيار ملفات من جهازك'
                  : 'اسحب ملفات الدليل وأفلتها هنا، أو اضغط لاختيار ملف (PDF أو Word .docx)'}
              </b>
              <small>
                سيتم تسجيل الملف ضمن دورة: <b>{cycle ? `${cycle.name} (${cycle.code})` : 'الدورة الحالية'}</b>
              </small>
            </div>
            <span className="dropzone-cta">{uploading ? 'يرجى الانتظار...' : '📁 استعراض الملفات'}</span>
          </div>
        )}

        {/* جدول الملفات المرفوعة لهذا البند */}
        <div className="uploaded-table-card">
          <div className="uploaded-head">
            <div>
              <b>📋 جدول الملفات والأدلة المرفوعة ({subs.length})</b>
              <span className="sm" style={{ marginRight: 8 }}>
                {subs.length > 0
                  ? 'يتم احتساب التقييم المجمّع لهذه الدورة من كافة الملفات المدرجة أدناه'
                  : 'لا توجد ملفات مرفوعة لهذا المعيار في هذه الدورة حتى الآن'}
              </span>
            </div>
            {!isCycleClosed && (
              <button
                type="button"
                className="mini primary"
                disabled={uploading}
                onClick={() => inputRef.current?.click()}
              >
                ➕ إضافة ملف
              </button>
            )}
          </div>

          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table className="tbl uploaded-files-table">
              <thead>
                <tr>
                  <th style={{ width: 48, textAlign: 'center' }}>#</th>
                  <th>اسم الملف المرفوع</th>
                  <th style={{ width: 135 }}>دورة التدقيق</th>
                  <th style={{ width: 145 }}>تاريخ ووقت الرفع</th>
                  <th style={{ width: 125 }}>حالة التقييم</th>
                  <th style={{ width: 85, textAlign: 'center' }}>الدرجة</th>
                  <th style={{ width: 205, textAlign: 'center' }}>الإجراءات</th>
                </tr>
              </thead>
              <tbody>
                {subs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="uploaded-empty-cell">
                      <div>📂 لم يتم رفع أي ملف دليل لهذا المعيار في هذه الدورة ({cycle?.name || 'الدورة الحالية'}) بعد.</div>
                      {!isCycleClosed && (
                        <button
                          type="button"
                          className="btn-upload-add"
                          style={{ marginTop: 8 }}
                          disabled={uploading}
                          onClick={() => inputRef.current?.click()}
                        >
                          ➕ إضافة أول ملف دليل في هذه الدورة
                        </button>
                      )}
                    </td>
                  </tr>
                ) : (
                  subs.map((sub, i) => (
                    <tr key={sub.id} className={i === 0 ? 'latest-row' : ''}>
                      <td className="num" style={{ textAlign: 'center', fontWeight: 800 }}>
                        {i + 1}
                      </td>
                      <td>
                        <div className="uploaded-file-cell">
                          <span className="file-type-badge">
                            {sub.file.toLowerCase().endsWith('.pdf') ? 'PDF' : 'DOCX'}
                          </span>
                          <span className="uploaded-name">{sub.file}</span>
                          {i === 0 && <span className="latest-tag">الأحدث</span>}
                        </div>
                      </td>
                      <td>
                        <span className="cycle-code-badge">
                          {sub.cycle_code || cycle?.code || '2025-2026-C1'}
                        </span>
                      </td>
                      <td className="sm">{new Date(sub.at).toLocaleString('ar')}</td>
                      <td><StatusChip status={sub.status} /></td>
                      <td className="num" style={{ textAlign: 'center', fontWeight: 800 }}>
                        {sub.score != null ? `${sub.score}%` : '—'}
                      </td>
                      <td>
                        <div className="uploaded-row-actions">
                          <button
                            type="button"
                            className="mini"
                            onClick={() => void openAuthenticatedUrl(`/api/submission/${sub.id}/download`)}
                            title="فتح ومعاينة الملف"
                          >
                            👁️ معاينة
                          </button>
                          {!isCycleClosed && (
                            <>
                              <button
                                type="button"
                                className="mini primary"
                                disabled={uploading}
                                onClick={() => inputRef.current?.click()}
                                title="إضافة ملف دليل آخر"
                              >
                                ➕ إضافة
                              </button>
                              <button
                                type="button"
                                className="mini danger"
                                disabled={deleting === sub.id}
                                onClick={() => onDeleteSub(sub.id, sub.file)}
                                title="حذف الملف من قائمة الأدلة الفعالة"
                              >
                                {deleting === sub.id ? '...' : '🗑️ حذف'}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* تقرير المدقق الذكي المنظم */}
      {st.reasons && st.reasons.length > 0 && (
        <section className="audit-report-panel">
          <div className="audit-report-head">
            <h4>📋 نتيجة الفحص والتدقيق</h4>
            {st.engine_status && st.engine_status !== st.status && (
              <span className="sm">
                (التقييم الآلي الأولي: {st.engine_status} → اعتمد المدقق: <b>{st.status}</b>)
              </span>
            )}
          </div>

          {grouped.verdicts.length > 0 && (
            <div className={`audit-block verdict-${statusKey(st.status)}`}>
              <div className="audit-block-title">حكم المدقق</div>
              <ul>{grouped.verdicts.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
          )}

          {grouped.found.length > 0 && (
            <div className="audit-block block-found">
              <div className="audit-block-title">ما تم رصده من شواهد في الدليل</div>
              <ul>{grouped.found.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
          )}

          {grouped.gaps.length > 0 && (
            <div className="audit-block block-gaps">
              <div className="audit-block-title">الفجوات والنواقص المرصودة</div>
              <ul>{grouped.gaps.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
          )}

          {grouped.actions.length > 0 && !isCompliant && (
            <div className="audit-block block-actions">
              <div className="audit-block-title">الإجراء التصحيحي المطلوب لإغلاق البند (CAR)</div>
              <ul>{grouped.actions.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
          )}

          {grouped.notes.length > 0 && (
            <div className="audit-block block-notes">
              <ul>{grouped.notes.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
          )}
        </section>
      )}

      {/* توجيهات وقرارات شعبة الإيزو */}
      {st.feedbacks.length > 0 && (
        <section className="fbk-box">
          <b>💬 قرارات وتوجيهات شعبة الأيزو المعتمدة:</b>
          {st.feedbacks.map((f, i) => (
            <p key={i}>
              <span>{f.message}</span>
              {f.correction && (
                <span className={`chip ${statusKey(f.correction)}`}>
                  ⚖️ القرار المعتمد: {f.correction}
                </span>
              )}
              <small>{new Date(f.at).toLocaleString('ar')}</small>
            </p>
          ))}
        </section>
      )}

      {/* أسئلة التحقق المرجعية */}
      <details className="std-questions">
        <summary>🔎 عناصر التحقق المرجعية في هذا البند ({st.questions.length})</summary>
        <ul>
          {st.questions.map((q, i) => <li key={i}>{q}</li>)}
        </ul>
      </details>
    </article>
  );
}

export function statusKey(s: string | null) {
  if (s === 'مطابق') return 'ok';
  if (s === 'ملاحظات') return 'warn';
  if (s === 'غير مطابق') return 'bad';
  if (s === 'غير مقروء') return 'scan';
  return 'none';
}

export function StatusDot({ status }: { status: string | null }) {
  const k = statusKey(status);
  const title = status || 'لم يُرفع بعد';
  return <span className={`sdot sdot-${k}`} title={title} />;
}

export function StatusChip({ status }: { status: string | null }) {
  if (!status) return <span className="chip none">لم يُرفع بعد</span>;
  const map: Record<string, { cls: string; icon: string }> = {
    'مطابق': { cls: 'ok', icon: '✓' },
    'ملاحظات': { cls: 'warn', icon: '!' },
    'غير مطابق': { cls: 'bad', icon: '✕' },
    'غير مقروء': { cls: 'scan', icon: '؟' },
  };
  const m = map[status] || { cls: 'none', icon: '•' };
  const label = status === 'غير مقروء' ? 'يحتاج مراجعة يدوية' : status;
  return <span className={`chip ${m.cls}`}>{m.icon} {label}</span>;
}
