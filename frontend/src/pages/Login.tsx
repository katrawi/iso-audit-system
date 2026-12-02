import { useState } from 'react';
import { api } from '../api';
import type { Me } from '../types';

export default function Login({ onLogin, error }: {
  onLogin: (token: string, me: Me) => void;
  error: string;
}) {
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    try {
      const r = await api<{
        token: string;
        role: 'admin' | 'unit';
        name: string;
        must_change_password?: boolean;
      }>('/login', { json: { username: u, password: p } });
      onLogin(r.token, {
        name: r.name,
        role: r.role,
        must_change_password: r.must_change_password,
      });
    } catch (e: any) {
      setMsg(e.message || 'تعذر تسجيل الدخول');
    } finally {
      setBusy(false);
    }
  };

  const metaEnv = (import.meta as any).env || {};
  const showDemo = Boolean(metaEnv.DEV) || metaEnv.VITE_SHOW_DEMO_CREDS === 'true';

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-logo-box">
          <img
            src="/zu-logo-full.png"
            alt="شعار جامعة الزرقاء — Zarqa University"
            className="login-logo-img"
          />
        </div>
        <h1>نظام التدقيق الداخلي الإلكتروني</h1>
        <p className="sub">
          جامعة الزرقاء · عمادة التطوير وضمان الجودة
          <br />
          <small>شعبة الأيزو والاعتماد الأكاديمي · ISO 21001:2025</small>
        </p>
        <label>
          اسم المستخدم
          <input
            value={u}
            onChange={(e) => setU(e.target.value)}
            autoFocus
            required
            autoComplete="username"
          />
        </label>
        <label>
          كلمة المرور
          <span className="pw-field">
            <input
              type={showPw ? 'text' : 'password'}
              value={p}
              onChange={(e) => setP(e.target.value)}
              required
              autoComplete="current-password"
            />
            <button
              type="button"
              className="pw-toggle"
              onClick={() => setShowPw((v) => !v)}
              aria-label={showPw ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
              title={showPw ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
              aria-pressed={showPw}
            >
              {showPw ? (
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                  <path fill="none" stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" strokeLinejoin="round"
                    d="M3 3l18 18M10.6 10.7a2 2 0 002.8 2.8M9.9 5.2A9.6 9.6 0 0112 5c5 0 9 4.5 9 7a11.7 11.7 0 01-2.4 3.4M6.2 6.5C3.9 8.1 3 10.3 3 12c0 2.5 4 7 9 7a9.3 9.3 0 004.3-1.1" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                  <path fill="none" stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" strokeLinejoin="round"
                    d="M3 12c0-2.5 4-7 9-7s9 4.5 9 7-4 7-9 7-9-4.5-9-7z" />
                  <circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
                </svg>
              )}
            </button>
          </span>
        </label>
        <button disabled={busy} className="primary">
          {busy ? '...' : 'دخول'}
        </button>
        {msg && <p className="err">{msg}</p>}
        {!msg && error && <p className="err">{error}</p>}
        {showDemo && (
          <details className="demo">
            <summary>حسابات بيئة التطوير</summary>
            <code>شعبة الإيزو (المدقّق): iso</code>
            <br />
            <code>كلية تكنولوجيا المعلومات: it</code>
            <br />
            <code>كلمة المرور الموحّدة: Zuj@Secure#2026</code>
          </details>
        )}
      </form>
    </div>
  );
}
