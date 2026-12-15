import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Lock, Plus, Trash2, UserCheck, UserX } from "lucide-react";
import { useState } from "react";
import { api, errorText } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { ago } from "../../lib/time";
import type { Role, UserRow } from "../../lib/types";
import { Badge, ErrorBox, Field, Modal, PageHeader, Spinner, useConfirm, useToast } from "../../lib/ui";

const ROLE_NOTE: Record<Role, string> = { owner: "Everything, including other owners", admin: "Manages people, settings, integrations and every number", editor: "Links numbers, plans and sends posts on numbers they own or share", viewer: "Reads analytics and calendars of numbers shared with them" };
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };

export default function Users() {
  const { me } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ title: string; email: string; password: string } | null>(null);
  const q = useQuery({ queryKey: ["users"], queryFn: async () => (await api.get<{ users: UserRow[] }>("/users")).users });
  const refresh = () => qc.invalidateQueries({ queryKey: ["users"] });
  const patch = useMutation({ mutationFn: (v: { id: string; role?: Role; active?: boolean }) => api.patch(`/users/${v.id}`, { role: v.role, active: v.active }), onSuccess: refresh, onError: (e) => toast.error(errorText(e)) });
  const reset = useMutation({ mutationFn: (u: UserRow) => api.post<{ temporaryPassword: string }>(`/users/${u.id}/reset-password`), onSuccess: (r, u) => setSecret({ title: "New temporary password", email: u.email, password: r.temporaryPassword }), onError: (e) => toast.error(errorText(e)) });
  const unlock = useMutation({ mutationFn: (u: UserRow) => api.post(`/users/${u.id}/unlock`), onSuccess: () => { toast.success("Unlocked"); refresh(); } });
  const del = useMutation({ mutationFn: (u: UserRow) => api.del(`/users/${u.id}`), onSuccess: () => { toast.success("Removed"); refresh(); }, onError: (e) => toast.error(errorText(e)) });
  const mayManage = (u: UserRow) => !!me && u.id !== me.id && (me.role === "owner" || RANK[me.role] > RANK[u.role]);
  const roles = (["viewer", "editor", "admin", "owner"] as Role[]).filter((r) => me && (me.role === "owner" || RANK[r] < RANK[me.role]));
  return (
    <div>
      <PageHeader title="People" subtitle="Everyone who can sign in. People are added here by an administrator; there is no public sign-up." actions={<button className="btn-primary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add a person</button>} />
      {q.isLoading ? <Spinner /> : q.isError ? <ErrorBox error={q.error} /> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50"><tr><th className="th">Person</th><th className="th">Role</th><th className="th">Status</th><th className="th">Last sign-in</th><th className="th text-right">Actions</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {q.data!.map((u) => (
                <tr key={u.id}>
                  <td className="td"><div className="font-medium">{u.name || u.email}{u.id === me?.id && <span className="ml-1 text-xs text-slate-400">(you)</span>}</div><div className="text-xs text-slate-500">{u.email}</div></td>
                  <td className="td">{mayManage(u) ? <select className="input !w-auto !py-1" value={u.role} onChange={(e) => patch.mutate({ id: u.id, role: e.target.value as Role })} aria-label={`Role of ${u.email}`}>{[...new Set([...roles, u.role])].map((r) => <option key={r} value={r} disabled={!roles.includes(r)}>{r}</option>)}</select> : <Badge tone={u.role === "owner" ? "violet" : "slate"}>{u.role}</Badge>}</td>
                  <td className="td"><div className="flex flex-wrap gap-1">{u.active ? <Badge tone="green">active</Badge> : <Badge tone="red">switched off</Badge>}{u.mustChangePassword && <Badge tone="amber">must change password</Badge>}{u.locked && <Badge tone="red">locked</Badge>}</div></td>
                  <td className="td text-slate-500">{u.lastLoginAt ? ago(u.lastLoginAt) : "never"}</td>
                  <td className="td"><div className="flex justify-end gap-1">
                    {mayManage(u) && <>
                      {u.locked && <button className="btn-ghost !p-2" aria-label="Unlock" title="Unlock" onClick={() => unlock.mutate(u)}><Lock className="h-4 w-4" /></button>}
                      <button className="btn-ghost !p-2" aria-label="Reset password" title="Reset password" onClick={async () => { if (await confirm({ title: `Reset the password of ${u.email}?`, text: "They are signed out and must choose a new password with the temporary one you will see next.", confirm: "Reset" })) reset.mutate(u); }}><KeyRound className="h-4 w-4" /></button>
                      <button className="btn-ghost !p-2" aria-label={u.active ? "Switch off" : "Switch on"} title={u.active ? "Switch off" : "Switch on"} onClick={() => patch.mutate({ id: u.id, active: !u.active })}>{u.active ? <UserX className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}</button>
                      <button className="btn-ghost !p-2 text-red-600" aria-label="Remove" title="Remove" onClick={async () => { if (await confirm({ title: `Remove ${u.email}?`, text: "Their numbers stay but have no owner. This cannot be undone.", confirm: "Remove", danger: true })) del.mutate(u); }}><Trash2 className="h-4 w-4" /></button>
                    </>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <AddUser roles={roles} onClose={() => setAdding(false)} onDone={(s) => { setAdding(false); refresh(); setSecret(s); }} />}
      {secret && (
        <Modal title={secret.title} onClose={() => setSecret(null)} footer={<button className="btn-primary" onClick={() => setSecret(null)}>Done</button>}>
          <p className="mb-2 text-sm">For <b>{secret.email}</b>. Share it privately: it is shown only now, and they must change it at first sign-in.</p>
          <div className="flex items-center gap-2 rounded-lg bg-slate-100 p-3 font-mono text-sm dark:bg-slate-800"><span className="flex-1 break-all">{secret.password}</span><button className="btn-secondary !px-2" onClick={() => { void navigator.clipboard.writeText(secret.password); toast.success("Copied"); }}><Copy className="h-4 w-4" /></button></div>
        </Modal>
      )}
    </div>
  );
}

function AddUser({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: (s: { title: string; email: string; password: string }) => void }) {
  const toast = useToast();
  const [f, setF] = useState<{ email: string; name: string; role: Role }>({ email: "", name: "", role: roles.includes("editor") ? "editor" : roles[0] });
  const m = useMutation({ mutationFn: () => api.post<{ temporaryPassword?: string }>("/users", f), onSuccess: (r) => onDone({ title: "Person added", email: f.email, password: r.temporaryPassword ?? "" }), onError: (e) => toast.error(errorText(e)) });
  return (
    <Modal title="Add a person" onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!f.email.trim() || m.isPending} onClick={() => m.mutate()}>Add</button></>}>
      <div className="space-y-3">
        <Field label="Email"><input className="input" type="email" autoFocus value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Role" hint={ROLE_NOTE[f.role]}><select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{roles.map((r) => <option key={r} value={r}>{r}</option>)}</select></Field>
        <p className="text-xs text-slate-500">A temporary password is created and shown once. The person chooses their own at first sign-in.</p>
      </div>
    </Modal>
  );
}
