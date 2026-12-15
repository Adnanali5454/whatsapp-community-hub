import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorText } from "../lib/api";
import type { Template } from "../lib/types";
import { Badge, Empty, ErrorBox, Modal, PageHeader, Spinner, useConfirm, useToast } from "../lib/ui";
import { ContentFields, contentPayload, emptyContent, type Content } from "./Calendar";

export default function Library() {
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<{ t?: Template } | null>(null);
  const q = useQuery({ queryKey: ["templates"], queryFn: async () => (await api.get<{ templates: Template[] }>("/templates")).templates });
  const del = useMutation({ mutationFn: (id: string) => api.del(`/templates/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ["templates"] }), onError: (e) => toast.error(errorText(e)) });
  return (
    <div>
      <PageHeader title="Templates" subtitle="Messages you reuse: a weekly tip, an event reminder, a poll. Pick one when writing a post or planning many." actions={<button className="btn-primary" onClick={() => setEdit({})}><Plus className="h-4 w-4" /> New template</button>} />
      {q.isLoading ? <Spinner /> : q.isError ? <ErrorBox error={q.error} /> : !q.data?.length ? <Empty title="No templates yet" text="Save the messages you send again and again." action={<button className="btn-primary" onClick={() => setEdit({})}>New template</button>} /> : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.map((t) => (
            <div key={t.id} className="card p-4">
              <div className="mb-1 flex items-center justify-between gap-2"><button className="truncate text-left font-medium hover:underline" onClick={() => setEdit({ t })}>{t.title}</button><div className="flex gap-1"><Badge>{t.kind}</Badge>{t.shared && <Badge tone="blue">shared</Badge>}{!t.mine && <Badge tone="violet">from a teammate</Badge>}</div></div>
              <p className="line-clamp-3 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">{t.body || "(no text)"}</p>
              {t.mine && <button className="btn-ghost mt-2 !px-2 text-red-600" onClick={async () => { if (await confirm({ title: `Delete "${t.title}"?`, confirm: "Delete", danger: true })) del.mutate(t.id); }}><Trash2 className="h-4 w-4" /> Delete</button>}
            </div>
          ))}
        </div>
      )}
      {edit && <Editor t={edit.t} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); qc.invalidateQueries({ queryKey: ["templates"] }); }} />}
    </div>
  );
}

function Editor({ t, onClose, onSaved }: { t?: Template; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(t?.title ?? "");
  const [shared, setShared] = useState(t?.shared ?? false);
  const [c, setC] = useState<Content>(t ? { kind: t.kind, body: t.body, pollOptions: t.pollOptions.join("\n"), pollMulti: false, mediaId: t.mediaId, mediaName: t.mediaId ? "(attached)" : "" } : emptyContent());
  const save = useMutation({
    mutationFn: () => { const p = contentPayload(c); const body = { title, shared, kind: p.kind, body: p.body, mediaId: p.mediaId, pollOptions: p.pollOptions }; return t ? api.put(`/templates/${t.id}`, body) : api.post("/templates", body); },
    onSuccess: () => { toast.success("Saved"); onSaved(); }, onError: (e) => toast.error(errorText(e)),
  });
  return (
    <Modal wide title={t ? "Edit template" : "New template"} onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!title.trim() || save.isPending} onClick={() => save.mutate()}>Save</button></>}>
      <div className="space-y-4">
        <div><label className="label" htmlFor="tt">Title</label><input id="tt" className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></div>
        <ContentFields value={c} onChange={setC} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with everyone who uses the hub</label>
      </div>
    </Modal>
  );
}
