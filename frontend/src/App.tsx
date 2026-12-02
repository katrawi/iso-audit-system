import { useEffect, useMemo, useState } from 'react';
import { api, getToken, setToken, clearToken } from './api';
import type { AuditCycleRow, CyclesResp, Me, StandardRow } from './types';
import Login from './pages/Login';
import UnitView, {
  normalizeStatus,
  STATUS_ORDER,
  StatusDot,
  type StatusKey,
} from './pages/UnitView';
import AdminView from './pages/AdminView';

const NAV_ADMIN = [
  { id: 'units', icon: '🏠', label: 'الرئيسية / الجهات' },
  { id: 'docs', icon: '📄', label: 'ضبط الوثائق' },
  { id: 'audits', icon: '🔎', label: 'التدقيق الداخلي/الخارجي' },
  { id: 'capa', icon: '🛠️', label: 'NC / CAPA' },
  { id: 'users', icon: '👥', label: 'المستخدمون' },
  { id: 'standards', icon: '⚙️', label: 'المعايير' },
  { id: 'auditlog', icon: '📜', label: 'سجل الأمان والنسخ' },
] as const;

const NAV_UNIT = [
  { id: 'workspace', icon: '🗂️', label: 'ساحة العمل' },
  { id: 'capas', icon: '🛠️', label: 'الإجراءات التصحيحية (CAPA)' },
  { id: 'report', icon: '📊', label: 'تقارير المطابقة' },
  { id: 'guide', icon: '📖', label: 'دليل التدقيق' },
] as const;

export default function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState('');
  const [adminTab, setAdminTab] = useState<'units' | 'users' | 'standards' | 'docs' | 'audits' | 'capa' | 'auditlog'>('units');
  const [unitTab, setUnitTab] = useState<'workspace' | 'capas' | 'report'>('workspace');
  const [unitStandards, setUnitStandards] = useState<StandardRow[]>([]);
  const [selectedStandardId, setSelectedStandardId] = useState<number | null>(null);
  const [unitStatusFilter, setUnitStatusFilter] = useState<StatusKey | 'all'>('all');
  const [standardsMenuOpen, setStandardsMenuOpen] = useState(true);
  const [showPwModal, setShowPwModal] = useState(false);

  const [cycles, setCycles] = useState<AuditCycleRow[]>([]);
  const [selectedCycleId, setSelectedCycleId] = useState<number | null>(null);
  const [showCyclesModal, setShowCyclesModal] = useState(false);

  const selectedCycle = useMemo(
    () => cycles.find((c) => c.id === selectedCycleId) || cycles.find((c) => c.is_current) || cycles[0] || null,
    [cycles, selectedCycleId]
  );

  const loadCycles = async () => {
    try {
      const r = await api<CyclesResp>('/cycles');
      setCycles(r.cycles || []);
      setSelectedCycleId((prev) => {
        if (prev && (r.cycles || []).some((c) => c.id === prev)) return prev;
        return r.current_cycle_id || r.cycles?.[0]?.id || null;
      });
    } catch {
      /* ignore */
    }
  };

  const visibleUnitStandards = useMemo(() => {
    if (unitStatusFilter === 'all') return unitStandards;
    return unitStandards.filter((s) => {
      const k = normalizeStatus(s.status);
      if (unitStatusFilter === 'no_evidence') return k === 'no_evidence' || k === 'غير مقروء';
      return k === unitStatusFilter;
    });
  }, [unitStandards, unitStatusFilter]);

  const activeStandardId = useMemo(() => {
    if (visibleUnitStandards.some((s) => s.id === selectedStandardId)) return selectedStandardId;
    if (unitStandards.some((s) => s.id === selectedStandardId)) return selectedStandardId;
    return visibleUnitStandards[0]?.id ?? unitStandards[0]?.id ?? null;
  }, [visibleUnitStandards, unitStandards, selectedStandardId]);

  const selectUnitStandard = (id: number) => {
    setSelectedStandardId(id);
    if (unitTab !== 'workspace') setUnitTab('workspace');
    setTimeout(() => {
      const el = document.getElementById('unit-workspace');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 40);
  };

  const load = () => {
    const t = getToken();
    if (!t) return;
    api<Me>('/me')
      .then((m) => {
        setMe(m);
        if (m.must_change_password) setShowPwModal(true);
        void loadCycles();
      })
      .catch((e) => {
        clearToken();
        setErr(String(e.message || e));
      });
  };

  useEffect(load, []);

  const handleLogout = async () => {
    try {
      await api('/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    clearToken();
    setMe(null);
    setUnitStandards([]);
    setSelectedStandardId(null);
    setUnitStatusFilter('all');
    setShowPwModal(false);
    setCycles([]);
    setSelectedCycleId(null);
  };

  if (!me) {
    return (
      <Login
        onLogin={(t, m) => {
          setToken(t);
          setMe(m);
          if (m.must_change_password) setShowPwModal(true);
          void loadCycles();
        }}
        error={err}
      />
    );
  }

  const nav = me.role === 'admin' ? NAV_ADMIN : NAV_UNIT;
  const activeId = me.role === 'admin' ? adminTab : unitTab;
  const today = new Intl.DateTimeFormat('ar-JO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());

  return (
    <div className={`app-shell ${me.role === 'unit' ? 'app-shell--unit' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-date">
          <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <rect x="3" y="4" width="18" height="18" rx="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
          <span>{today}</span>
        </div>

        <div className="user-profile">
          <div className="user-avatar">{me.name.trim().slice(0, 1)}</div>
          <div className="user-info">
            <div className="user-name">{me.name}</div>
            <div className="user-role">{me.role === 'admin' ? 'شعبة الأيزو والاعتماد' : 'جهة / كلية'}</div>
          </div>
          <button
            type="button"
            className="mini"
            style={{ background: 'rgba(255,255,255,.12)', color: '#fff', border: '1px solid rgba(255,255,255,.22)', padding: '3px 7px', fontSize: 11 }}
            onClick={() => setShowPwModal(true)}
            title="تغيير كلمة المرور"
          >
            🔑
          </button>
        </div>

        <ul className="nav-list">
          {nav.map((item) => {
            if (item.id === 'guide') {
              return (
                <li className="nav-item" key={item.id}>
                  <a href="/guide.html" target="_blank" rel="noopener noreferrer">
                    <span className="nav-icon">{item.icon}</span>
                    {item.label}
                  </a>
                </li>
              );
            }
            const active = activeId === item.id;
            if (me.role === 'unit' && item.id === 'workspace') {
              return (
                <li className="nav-item nav-item-workspace" key={item.id}>
                  <button
                    className={`nav-btn ${active ? 'active' : ''}`}
                    onClick={() => {
                      if (unitTab !== 'workspace') {
                        setUnitTab('workspace');
                        setStandardsMenuOpen(true);
                      } else {
                        setStandardsMenuOpen((o) => !o);
                      }
                    }}
                    aria-expanded={standardsMenuOpen}
                  >
                    <span className="nav-icon">{item.icon}</span>
                    <span style={{ flex: 1 }}>{item.label}</span>
                    {unitStandards.length > 0 && (
                      <span className="sidebar-std-count">{visibleUnitStandards.length}</span>
                    )}
                    <span className={`sidebar-std-chevron ${standardsMenuOpen ? 'open' : ''}`}>▾</span>
                  </button>

                  {standardsMenuOpen && (
                    <div className="sidebar-standards" aria-label="معايير الجهة">
                      <div className="sidebar-std-head">
                        <span>معايير الجهة</span>
                        {unitStatusFilter !== 'all' ? (
                          <button
                            type="button"
                            className="sidebar-std-reset"
                            onClick={() => setUnitStatusFilter('all')}
                            title="إلغاء التصفية وعرض جميع المعايير"
                          >
                            {STATUS_ORDER.find((s) => s.key === unitStatusFilter)?.label || unitStatusFilter} ×
                          </button>
                        ) : (
                          <span className="sidebar-std-hint">{visibleUnitStandards.length} معيار</span>
                        )}
                      </div>

                      <div className="sidebar-std-list">
                        {visibleUnitStandards.length === 0 ? (
                          <div className="sidebar-std-empty">
                            <span>لا توجد معايير ضمن هذه الحالة</span>
                            {unitStatusFilter !== 'all' && (
                              <button
                                type="button"
                                className="sidebar-std-reset"
                                onClick={() => setUnitStatusFilter('all')}
                              >
                                عرض الكل
                              </button>
                            )}
                          </div>
                        ) : (
                          visibleUnitStandards.map((st) => {
                            const isSelected = activeStandardId === st.id && unitTab === 'workspace';
                            return (
                              <button
                                key={st.id}
                                type="button"
                                className={`sidebar-std-item ${isSelected ? 'active' : ''}`}
                                onClick={() => selectUnitStandard(st.id)}
                                title={`${st.code} — ${st.title}`}
                              >
                                <span className="sidebar-std-code">{st.code}</span>
                                <span className="sidebar-std-main">
                                  <span className="sidebar-std-title">{st.title}</span>
                                  <span className="sidebar-std-meta">
                                    {st.section}
                                    {st.submissions?.length ? ` · ${st.submissions.length} ملف` : ''}
                                  </span>
                                </span>
                                <StatusDot status={st.status} />
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            }
            return (
              <li className="nav-item" key={item.id}>
                <button
                  className={`nav-btn ${active ? 'active' : ''}`}
                  onClick={() => {
                    if (me.role === 'admin') setAdminTab(item.id as any);
                    else setUnitTab(item.id as 'workspace' | 'capas' | 'report');
                  }}
                >
                  <span className="nav-icon">{item.icon}</span>
                  {item.label}
                </button>
              </li>
            );
          })}
        </ul>

        <button className="logout-btn" onClick={() => void handleLogout()}>
          <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <polyline points="16 17 21 12 16 7" />
            <line x1="21" y1="12" x2="9" y2="12" />
          </svg>
          تسجيل الخروج
        </button>

        <div className="sidebar-skyline">
          <svg viewBox="0 0 240 60" width="100%" fill="none" stroke="#ffffff" strokeWidth="1.2">
            <path d="M0 58 H240 M12 58 V30 H34 V58 M42 58 V18 L56 10 L70 18 V58 M78 58 V34 H115 V58 M124 58 V22 H152 V58 M160 58 V28 H194 V58 M202 58 V36 H228 V58" />
          </svg>
        </div>
      </aside>

      <div className="main-area">
        <header className="top-header">
          <div className="header-building-art">
            <svg viewBox="0 0 360 110" width="340" height="110" fill="none">
              <rect x="40" y="25" width="290" height="85" fill="#e9e2d0" opacity="0.22" />
              <rect x="85" y="15" width="170" height="95" fill="#184b88" opacity="0.35" />
              <rect x="115" y="32" width="110" height="32" fill="#d4e7fb" opacity="0.25" />
              <text x="170" y="54" fill="#ffffff" opacity="0.55" fontSize="13" fontWeight="700" textAnchor="middle" fontFamily="Cairo">
                جامعة الزرقاء
              </text>
            </svg>
          </div>

          <div className="header-brand">
            <div className="header-slogan">مستقبل أكثر تميزاً ... نحو جامعة رائدة عالمياً</div>
            <div className="uni-logo-box">
              <div className="uni-crest">
                <img src="/zu-crest.png" alt="شعار جامعة الزرقاء" className="uni-crest-img" />
              </div>
              <div className="uni-title">
                <h1>جامعة الزرقاء</h1>
                <span>Zarqa University</span>
              </div>
            </div>
          </div>

          <svg className="header-wave" viewBox="0 0 1200 30" preserveAspectRatio="none">
            <path d="M0,18 Q300,0 600,16 T1200,14 L1200,30 L0,30 Z" fill="#edf2f8" />
          </svg>
        </header>

        <div className="main-content">
          {/* شريط دورة التدقيق العلوي (دورتان سنوياً) */}
          {cycles.length > 0 && selectedCycle && (
            <div className="cycle-switcher-bar">
              <div className="cycle-switcher-main">
                <span className="cycle-switcher-icon">🗓️</span>
                <div className="cycle-switcher-label">
                  <strong>دورة التدقيق المعتمدة:</strong>
                  <span className="cycle-code-pill">{selectedCycle.code}</span>
                </div>
                <select
                  className="cycle-select"
                  value={selectedCycle.id}
                  onChange={(e) => setSelectedCycleId(Number(e.target.value))}
                  aria-label="اختيار دورة التدقيق"
                >
                  {cycles.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code}) {c.is_current ? '★ المعتمدة حالياً' : ''} — [{c.status}]
                    </option>
                  ))}
                </select>
                <span
                  className={`cycle-status-badge ${
                    selectedCycle.status === 'نشطة'
                      ? 'cycle-status-active'
                      : selectedCycle.status === 'مغلقة'
                      ? 'cycle-status-closed'
                      : 'cycle-status-planned'
                  }`}
                >
                  {selectedCycle.status === 'نشطة'
                    ? '🟢 دورة نشطة (مفتوحة للرفع)'
                    : selectedCycle.status === 'مغلقة'
                    ? '🔒 دورة مؤرشفة (للقراءة فقط)'
                    : '⏳ دورة مخططة'}
                </span>
                {(selectedCycle.start_date || selectedCycle.end_date) && (
                  <span className="cycle-dates-chip">
                    الفترة: {selectedCycle.start_date || '—'} إلى {selectedCycle.end_date || '—'}
                  </span>
                )}
              </div>

              <div className="cycle-switcher-actions">
                {!selectedCycle.is_current && (
                  <button
                    type="button"
                    className="mini"
                    onClick={() => {
                      const cur = cycles.find((c) => c.is_current);
                      if (cur) setSelectedCycleId(cur.id);
                    }}
                    title="العودة إلى الدورة النشطة الحالية"
                  >
                    ↩ العودة للدورة الحالية
                  </button>
                )}
                {me.role === 'admin' && (
                  <button
                    type="button"
                    className="mini primary"
                    onClick={() => setShowCyclesModal(true)}
                  >
                    ⚙️ إدارة دورات التدقيق السنوية
                  </button>
                )}
              </div>
            </div>
          )}

          {me.must_change_password && (
            <div className="card" style={{ background: '#fffbeb', borderColor: '#fde68a', marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ color: '#92400e', fontWeight: 700, fontSize: '.9rem' }}>
                ⚠️ تنبيه أمني: يرجى تحديث كلمة المرور الخاصة بحسابكم لاعتماد التشفير القياسي PBKDF2-SHA256.
              </span>
              <button className="mini primary" onClick={() => setShowPwModal(true)}>
                تحديث كلمة المرور الآن
              </button>
            </div>
          )}

          {me.role === 'admin' ? (
            <AdminView
              tab={adminTab}
              onTabChange={setAdminTab}
              cycle={selectedCycle}
              onManageCycles={() => setShowCyclesModal(true)}
            />
          ) : (
            <UnitView
              tab={unitTab}
              onTabChange={setUnitTab}
              selectedId={selectedStandardId}
              onSelectId={setSelectedStandardId}
              statusFilter={unitStatusFilter}
              onStatusFilterChange={setUnitStatusFilter}
              onStandardsLoaded={setUnitStandards}
              cycle={selectedCycle}
            />
          )}
        </div>

        <footer className="app-footer">
          <div className="footer-values">
            <div className="footer-value-item">
              <span>💎</span> التميز
            </div>
            <div className="footer-value-item">
              <span>🤝</span> الشراكة
            </div>
            <div className="footer-value-item">
              <span>💡</span> الابتكار
            </div>
            <div className="footer-value-item">
              <span>🌱</span> الاستدامة
            </div>
          </div>
          <div className="footer-slogan">جامعة الزرقاء ... جودة في التعليم، وريادة في التطوير</div>
          <div style={{ fontSize: 12, color: '#9ec1e6' }}>© {new Date().getFullYear()} وحدة التطوير وضمان الجودة</div>
        </footer>
      </div>

      {showPwModal && (
        <ChangePasswordModal
          mandatory={!!me.must_change_password}
          onClose={() => setShowPwModal(false)}
          onChanged={() => {
            setMe((prev) => (prev ? { ...prev, must_change_password: false } : prev));
            setShowPwModal(false);
          }}
        />
      )}

      {showCyclesModal && me.role === 'admin' && (
        <CyclesManagerModal
          cycles={cycles}
          selectedCycleId={selectedCycle?.id || null}
          onSelectCycle={(cid) => setSelectedCycleId(cid)}
          onReload={loadCycles}
          onClose={() => setShowCyclesModal(false)}
        />
      )}
    </div>
  );
}

function CyclesManagerModal({
  cycles,
  selectedCycleId,
  onSelectCycle,
  onReload,
  onClose,
}: {
  cycles: AuditCycleRow[];
  selectedCycleId: number | null;
  onSelectCycle: (id: number) => void;
  onReload: () => Promise<void>;
  onClose: () => void;
}) {
  const [academicYear, setAcademicYear] = useState('2026/2027');
  const [cycleNo, setCycleNo] = useState<number>(1);
  const [name, setName] = useState('');
  const [startDate, setStartDate] = useState('2026-10-01');
  const [endDate, setEndDate] = useState('2027-02-28');
  const [status, setStatus] = useState<'مخططة' | 'نشطة' | 'مغلقة'>('مخططة');
  const [isCurrent, setIsCurrent] = useState(false);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const createCycle = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    try {
      const r = await api<AuditCycleRow>('/admin/cycles', {
        json: {
          academic_year: academicYear,
          cycle_no: cycleNo,
          name: name.trim(),
          start_date: startDate,
          end_date: endDate,
          status,
          is_current: isCurrent,
          notes,
        },
      });
      await onReload();
      if (r?.id) onSelectCycle(r.id);
      setName('');
      setNotes('');
    } catch (ex: any) {
      setMsg(ex.message || 'تعذر إنشاء الدورة');
    } finally {
      setBusy(false);
    }
  };

  const activateCycle = async (c: AuditCycleRow) => {
    setBusy(true);
    setMsg('');
    try {
      await api(`/admin/cycles/${c.id}/activate`, { method: 'POST' });
      await onReload();
      onSelectCycle(c.id);
    } catch (ex: any) {
      setMsg(ex.message || 'تعذر تفعيل الدورة');
    } finally {
      setBusy(false);
    }
  };

  const changeCycleStatus = async (c: AuditCycleRow, newStatus: string) => {
    setBusy(true);
    setMsg('');
    try {
      await api(`/admin/cycles/${c.id}`, {
        method: 'PUT',
        json: {
          academic_year: c.academic_year,
          cycle_no: c.cycle_no,
          name: c.name,
          start_date: c.start_date,
          end_date: c.end_date,
          status: newStatus,
          is_current: newStatus === 'نشطة' ? true : c.is_current,
          notes: c.notes,
        },
      });
      await onReload();
    } catch (ex: any) {
      setMsg(ex.message || 'تعذر تحديث حالة الدورة');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="إدارة دورات التدقيق السنوية" onClick={onClose}>
      <div className="box" style={{ maxWidth: 920 }} onClick={(e) => e.stopPropagation()}>
        <header className="std-head">
          <div>
            <h3>🗓️ إدارة دورات التدقيق نصف السنوية (دورتان في العام الأكاديمي)</h3>
            <p className="muted sm" style={{ marginTop: 4 }}>
              تُربط جميع الملفات والأدلة المرفوعة وتقارير المطابقة وسجلات CAPA بالدورة المعتمدة لعزل أعمال كل فصل دراسي بدقة.
            </p>
          </div>
          <button className="mini" onClick={onClose}>
            إغلاق ✕
          </button>
        </header>

        {msg && <p className="err" style={{ marginBottom: 10 }}>{msg}</p>}

        <div className="table-wrap" style={{ marginTop: 10, marginBottom: 16 }}>
          <table className="units-table">
            <thead>
              <tr>
                <th>رمز الدورة</th>
                <th>العام الأكاديمي</th>
                <th>الدورة</th>
                <th>اسم الدورة</th>
                <th>الفترة الزمنية</th>
                <th>الملفات المرفوعة</th>
                <th>الحالة</th>
                <th>إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {cycles.map((c) => (
                <tr key={c.id} style={c.id === selectedCycleId ? { background: '#eff6ff' } : undefined}>
                  <td>
                    <code style={{ fontWeight: 800, color: '#1e3a8a' }}>{c.code}</code>
                    {c.is_current && (
                      <span className="tag ok" style={{ marginRight: 6, fontSize: 10 }}>
                        ★ الحالية
                      </span>
                    )}
                  </td>
                  <td><strong>{c.academic_year}</strong></td>
                  <td>{c.cycle_no === 1 ? 'الدورة الأولى (ف1)' : 'الدورة الثانية (ف2)'}</td>
                  <td>{c.name}</td>
                  <td className="sm muted">{c.start_date || '—'} → {c.end_date || '—'}</td>
                  <td><strong>{c.submissions_count ?? 0}</strong> ملف</td>
                  <td>
                    <span className={`tag ${c.status === 'نشطة' ? 'ok' : c.status === 'مغلقة' ? 'bad' : 'warn'}`}>
                      {c.status}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="mini"
                        onClick={() => onSelectCycle(c.id)}
                      >
                        👁️ استعراض
                      </button>
                      {!c.is_current && (
                        <button
                          type="button"
                          className="mini primary"
                          disabled={busy}
                          onClick={() => void activateCycle(c)}
                          title="اعتماد هذه الدورة كدورة حالية للرفع والتقييم"
                        >
                          ★ اعتماد كدورة حالية
                        </button>
                      )}
                      {c.status !== 'مغلقة' ? (
                        <button
                          type="button"
                          className="mini danger"
                          disabled={busy}
                          onClick={() => void changeCycleStatus(c, 'مغلقة')}
                          title="إغلاق وأرشفة الدورة لمنع رفع أو حذف الملفات فيها"
                        >
                          🔒 إغلاق وأرشفة
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="mini"
                          disabled={busy}
                          onClick={() => void changeCycleStatus(c, 'نشطة')}
                        >
                          🔓 إعادة فتح
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form onSubmit={createCycle} className="card" style={{ background: '#f8fafc', border: '1px solid #e2e8f0' }}>
          <h4 style={{ margin: '0 0 10px', color: '#0b2545' }}>➕ فتح دورة تدقيق جديدة</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
            <label className="sm" style={{ fontWeight: 700 }}>
              العام الأكاديمي
              <input
                value={academicYear}
                onChange={(e) => setAcademicYear(e.target.value)}
                placeholder="مثال: 2026/2027"
                required
                style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', marginTop: 4 }}
              />
            </label>
            <label className="sm" style={{ fontWeight: 700 }}>
              رقم الدورة السنوية
              <select
                value={cycleNo}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setCycleNo(n);
                  if (n === 1) {
                    setStartDate(`${academicYear.slice(0, 4)}-10-01`);
                    setEndDate(`${academicYear.slice(5, 9) || '2027'}-02-28`);
                  } else {
                    setStartDate(`${academicYear.slice(5, 9) || '2027'}-03-01`);
                    setEndDate(`${academicYear.slice(5, 9) || '2027'}-08-31`);
                  }
                }}
                style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', marginTop: 4 }}
              >
                <option value={1}>الدورة الأولى — الفصل الأول (C1)</option>
                <option value={2}>الدورة الثانية — الفصل الثاني (C2)</option>
              </select>
            </label>
            <label className="sm" style={{ fontWeight: 700 }}>
              تاريخ البداية
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', marginTop: 4 }}
              />
            </label>
            <label className="sm" style={{ fontWeight: 700 }}>
              تاريخ النهاية
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', marginTop: 4 }}
              />
            </label>
            <label className="sm" style={{ fontWeight: 700 }}>
              الحالة الابتدائية
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as any)}
                style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', marginTop: 4 }}
              >
                <option value="مخططة">مخططة</option>
                <option value="نشطة">نشطة</option>
                <option value="مغلقة">مغلقة</option>
              </select>
            </label>
            <label className="sm" style={{ fontWeight: 700 }}>
              عنوان مخصص (اختياري)
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="يُولّد تلقائياً إن تُرك فارغاً"
                style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', marginTop: 4 }}
              />
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, flexWrap: 'wrap', gap: 10 }}>
            <label className="sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={isCurrent}
                onChange={(e) => setIsCurrent(e.target.checked)}
              />
              اعتمادها فوراً كدورة حالية للنظام
            </label>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? '...' : '➕ إنشاء وحفظ الدورة'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ChangePasswordModal({
  mandatory,
  onClose,
  onChanged,
}: {
  mandatory: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api('/change-password', {
        json: { current_password: currentPassword, new_password: newPassword },
      });
      onChanged();
    } catch (ex: any) {
      setErr(ex.message || 'تعذر تغيير كلمة المرور');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="تغيير كلمة المرور" onClick={onClose}>
      <div className="box" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
        <header className="std-head">
          <h3>🔑 تغيير كلمة المرور</h3>
          <button className="mini" onClick={onClose}>
            إغلاق ✕
          </button>
        </header>
        {mandatory && (
          <p className="sm" style={{ color: '#b45309', marginBottom: 10 }}>
            يستخدم هذا الحساب كلمة مرور قديمة؛ ننصح بتحديثها إلى كلمة مرور قوية (10 أحرف على الأقل تشمل حروفاً كبيرة وصغيرة وأرقاماً أو رموزاً).
          </p>
        )}
        {err && <p className="err">{err}</p>}
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 10 }}>
          <label className="sm" style={{ fontWeight: 700 }}>
            كلمة المرور الحالية
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginTop: 4 }}
            />
          </label>
          <label className="sm" style={{ fontWeight: 700 }}>
            كلمة المرور الجديدة (10 أحرف على الأقل، 3 فئات)
            <input
              type="password"
              required
              minLength={10}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginTop: 4 }}
            />
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="mini" onClick={onClose}>
              لاحقاً
            </button>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? '...' : 'حفظ كلمة المرور'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
