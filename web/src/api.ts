async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      // CSRF: the server requires this on every state-changing request. Sending
      // it on GETs too is harmless and keeps the helper uniform.
      'X-Requested-With': 'patzer',
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    let err: unknown;
    try { err = await res.json(); } catch { err = null; }
    const e = new Error((err as { error?: string })?.error ?? `HTTP ${res.status}`) as Error & { status?: number; data?: unknown };
    e.status = res.status;
    e.data = err;
    throw e;
  }
  return res.json() as Promise<T>;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined }),
  postText: <T>(path: string, body: string) =>
    request<T>(path, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: body !== undefined ? JSON.stringify(body) : undefined }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};
