export class ApiError extends Error {
  constructor(public status: number, message: string, public code: string) { super(message); }
}

type Listener = (e: ApiError) => void;
const listeners = new Set<Listener>();
export const onApiError = (fn: Listener) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

async function request<T>(method: string, path: string, body?: unknown, form?: FormData): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method, credentials: "same-origin",
    headers: { "x-requested-with": "hub", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const err = new ApiError(res.status, json?.error ?? `Request failed (${res.status})`, json?.code ?? "error");
    if (res.status === 401 || err.code === "password_change_required") listeners.forEach((l) => l(err));
    throw err;
  }
  return json as T;
}

export const api = {
  get: <T,>(path: string) => request<T>("GET", path),
  post: <T,>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  put: <T,>(path: string, body: unknown = {}) => request<T>("PUT", path, body),
  patch: <T,>(path: string, body: unknown = {}) => request<T>("PATCH", path, body),
  del: <T,>(path: string) => request<T>("DELETE", path),
  upload: <T,>(path: string, file: File) => { const f = new FormData(); f.append("file", file); return request<T>("POST", path, undefined, f); },
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
