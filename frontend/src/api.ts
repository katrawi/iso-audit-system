const TOKEN_KEY = 'zu_iso_token';

export const getToken = () =>
  sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';

export const setToken = (t: string) => {
  sessionStorage.setItem(TOKEN_KEY, t);
  localStorage.removeItem(TOKEN_KEY);
};

export const clearToken = () => {
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
};

export async function api<T = any>(
  path: string,
  opts: { method?: string; json?: any; form?: FormData } = {}
): Promise<T> {
  const t = getToken();
  const method = opts.method
    || (opts.json !== undefined ? 'POST' : opts.form ? 'POST' : 'GET');
  const url = '/api' + path;
  const headers: Record<string, string> = {};
  if (t) {
    headers['Authorization'] = `Bearer ${t}`;
  }
  let body: any;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    body = opts.form;
    if (t && !opts.form.has('token')) opts.form.append('token', t);
  }
  const res = await fetch(url, { method, headers, body });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json())?.detail || msg; } catch { /* ignore */ }
    if (typeof msg === 'object') msg = JSON.stringify(msg);
    throw new Error(String(msg));
  }
  return res.json();
}

export function uploadFile(standardId: number, file: File, cycleId?: number | null) {
  const t = getToken();
  const fd = new FormData();
  fd.append('token', t);
  fd.append('file', file);
  if (cycleId) fd.append('cycle_id', String(cycleId));
  const headers: Record<string, string> = t ? { Authorization: `Bearer ${t}` } : {};
  return fetch(`/api/upload/${standardId}`, { method: 'POST', headers, body: fd })
    .then(async (r) => {
      if (!r.ok) {
        let m: any = 'فشل الرفع';
        try { m = (await r.json())?.detail || m; } catch { /* ignore */ }
        throw new Error(typeof m === 'object' ? 'فشل الرفع' : String(m));
      }
      return r.json();
    });
}

export async function openAuthenticatedUrl(path: string, download = false) {
  let ticket = getToken();
  try {
    const res = await api<{ ticket: string }>('/ticket', { method: 'POST' });
    if (res?.ticket) ticket = res.ticket;
  } catch {
    /* fallback to session token */
  }
  const sep = path.includes('?') ? '&' : '?';
  const url = `${path}${sep}token=${encodeURIComponent(ticket)}`;
  if (download) {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}
