import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, errorText } from "../lib/api";
import { useAuth } from "../lib/auth";
import { Field } from "../lib/ui";

function Shell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  const { config } = useAuth();
  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-600 text-xl font-bold text-white">{config.appName.slice(0, 1)}</div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-sm text-slate-500">{subtitle}</p>
        </div>
        <div className="card p-5">{children}</div>
      </div>
    </div>
  );
}

function useAfterAuth() {
  const qc = useQueryClient();
  const { refresh } = useAuth();
  return async () => { qc.clear(); await refresh(); };
}

export function SetupPage() {
  const { config } = useAuth();
  const after = useAfterAuth();
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const m = useMutation({ mutationFn: () => api.post("/setup", f), onSuccess: after });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <Shell title={`Welcome to ${config.appName}`} subtitle="Create the owner account to get started.">
      <form onSubmit={submit} className="space-y-3">
        <Field label="Your name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus required /></Field>
        <Field label="Email"><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></Field>
        <Field label="Password" hint="At least 10 characters with letters and a number."><input className="input" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></Field>
        {m.isError && <p className="text-sm text-red-600">{errorText(m.error)}</p>}
        <button className="btn-primary w-full" disabled={m.isPending}>{m.isPending ? "Creating..." : "Create owner account"}</button>
      </form>
    </Shell>
  );
}

export function LoginPage() {
  const { config } = useAuth();
  const after = useAfterAuth();
  const [f, setF] = useState({ email: "", password: "" });
  const m = useMutation({ mutationFn: () => api.post("/auth/login", f), onSuccess: after });
  return (
    <Shell title={config.appName} subtitle="Sign in to continue.">
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="space-y-3">
        <Field label="Email"><input className="input" type="email" autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoFocus required /></Field>
        <Field label="Password"><input className="input" type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></Field>
        {m.isError && <p className="text-sm text-red-600">{errorText(m.error)}</p>}
        <button className="btn-primary w-full" disabled={m.isPending}>{m.isPending ? "Signing in..." : "Sign in"}</button>
      </form>
    </Shell>
  );
}

export function ChangePasswordPage({ forced }: { forced?: boolean }) {
  const after = useAfterAuth();
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const [done, setDone] = useState(false);
  const m = useMutation({ mutationFn: () => api.post("/auth/password", { current: f.current, next: f.next }), onSuccess: async () => { setDone(true); await after(); } });
  const mismatch = f.again.length > 0 && f.again !== f.next;
  const form = (
    <form onSubmit={(e) => { e.preventDefault(); if (!mismatch) m.mutate(); }} className="space-y-3">
      <Field label="Current password"><input className="input" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required /></Field>
      <Field label="New password" hint="At least 10 characters with letters and a number."><input className="input" type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required /></Field>
      <Field label="New password again"><input className="input" type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} required /></Field>
      {mismatch && <p className="text-sm text-red-600">The two passwords do not match.</p>}
      {m.isError && <p className="text-sm text-red-600">{errorText(m.error)}</p>}
      {done && <p className="text-sm text-green-700">Password changed.</p>}
      <button className="btn-primary w-full" disabled={m.isPending || mismatch}>Change password</button>
    </form>
  );
  return forced ? <Shell title="Choose a new password" subtitle="Your password was set by an administrator. Pick your own to continue.">{form}</Shell> : <div className="mx-auto max-w-sm"><h1 className="mb-4 text-2xl font-semibold">Change password</h1><div className="card p-5">{form}</div></div>;
}
