/** Admin: create people (name + password), reset passwords, rename, deactivate, and View as anyone (read only). */
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ago } from './format';
import { adminCall, useIsAdmin, useSession } from './supabase';
import { Button, Card, Chip, Empty, Field, Icons, Modal, Notice, PageHeader, Skeleton, cx, inputCls } from './ui';

interface PersonRow {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'member';
  active: boolean;
  createdAt: string;
  lastSignIn: string | null;
}
interface Pending {
  name: string;
  email: string;
  role: 'admin' | 'member';
}

const internalEmail = (e: string) => e.endsWith('.invalid');

export function People() {
  const isAdmin = useIsAdmin();
  const me = useSession((s) => s.session?.user.id);
  const setViewAs = useSession((s) => s.setViewAs);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['admin-people'], queryFn: () => adminCall<{ people: PersonRow[]; pending: Pending[] }>({ action: 'list' }), enabled: isAdmin });
  const [dialog, setDialog] = useState<null | { kind: 'create'; preset?: Pending } | { kind: 'edit'; p: PersonRow }>(null);
  const update = useMutation({
    mutationFn: (b: Record<string, unknown>) => adminCall({ action: 'update', ...b }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-people'] });
      void qc.invalidateQueries({ queryKey: ['people-directory'] });
    },
  });
  if (!isAdmin) return <Empty title="Admins only">Only the admin can manage people.</Empty>;
  const d = list.data;
  return (
    <div>
      <PageHeader title="People" sub="Only you can give access. Everyone signs in by picking their name and typing the password you set; there is no sign-up." actions={<Button variant="primary" onClick={() => setDialog({ kind: 'create' })}>{Icons.plus} Add person</Button>} />
      {list.isLoading ? <Skeleton className="h-60" /> : list.isError ? <Notice tone="bear">{(list.error as Error).message}</Notice> : (
        <div className="space-y-5">
          {d!.pending.length > 0 && (
            <Card>
              <h2 className="text-[15px] font-semibold">Ready to add</h2>
              <p className="mt-0.5 text-xs text-muted">Known people without an account yet. Set a password to give them access.</p>
              <ul className="mt-3 divide-y divide-line">
                {d!.pending.map((p) => (
                  <li key={p.email} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <span><b>{p.name}</b> <span className="text-sm text-muted">{p.email}</span> {p.role === 'admin' && <Chip tone="accent">Admin</Chip>}</span>
                    <Button size="sm" variant="primary" onClick={() => setDialog({ kind: 'create', preset: p })}>Create account</Button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card className="!p-0">
            <div className="overflow-x-auto">
              <table className="data-table w-full min-w-[760px] text-sm">
                <thead><tr className="text-left"><th className="!pl-4 sm:!pl-5">Name</th><th>Role</th><th>Status</th><th>Email (not used to sign in)</th><th>Last sign-in</th><th className="!pr-4 text-right sm:!pr-5">Actions</th></tr></thead>
                <tbody>
                  {d!.people.map((p) => (
                    <tr key={p.id} className={cx(!p.active && 'opacity-60')}>
                      <td className="!pl-4 font-semibold sm:!pl-5">{p.name}{p.id === me && <span className="ml-2 text-xs font-normal text-muted">you</span>}</td>
                      <td>{p.role === 'admin' ? <Chip tone="accent">Admin</Chip> : <Chip>Member</Chip>}</td>
                      <td>{p.active ? <Chip tone="bull">Active</Chip> : <Chip tone="bear">Deactivated</Chip>}</td>
                      <td className="text-muted">{internalEmail(p.email) ? 'none' : p.email}</td>
                      <td className="text-muted">{p.lastSignIn ? ago(Date.parse(p.lastSignIn)) : 'never'}</td>
                      <td className="!pr-4 text-right sm:!pr-5">
                        <span className="inline-flex flex-wrap justify-end gap-1">
                          {p.id !== me && <Button size="sm" onClick={() => { setViewAs({ id: p.id, name: p.name }); void navigate({ to: '/portfolio' }); }}>{Icons.eye} View as</Button>}
                          <Button size="sm" onClick={() => setDialog({ kind: 'edit', p })}>{Icons.edit} Edit</Button>
                          {p.id !== me && <Button size="sm" variant={p.active ? 'danger' : 'ghost'} disabled={update.isPending} onClick={() => (p.active ? confirm(`Deactivate ${p.name}? They will be signed out and cannot sign in. Their data is kept.`) : true) && update.mutate({ id: p.id, active: !p.active })}>{p.active ? 'Deactivate' : 'Reactivate'}</Button>}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          {update.isError && <Notice tone="bear">{(update.error as Error).message}</Notice>}
        </div>
      )}
      {dialog?.kind === 'create' && <CreateDialog preset={dialog.preset} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <EditDialog p={dialog.p} self={dialog.p.id === me} onClose={() => setDialog(null)} />}
    </div>
  );
}

function CreateDialog({ preset, onClose }: { preset?: Pending; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(preset?.name ?? '');
  const [email, setEmail] = useState(preset?.email ?? '');
  const [pw, setPw] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>(preset?.role ?? 'member');
  const m = useMutation({
    mutationFn: () => adminCall({ action: 'create', name, email, password: pw, role }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-people'] });
      void qc.invalidateQueries({ queryKey: ['people-directory'] });
      onClose();
    },
  });
  return (
    <Modal title="Add person" sub="They sign in by picking this name and typing this password. Share the password with them yourself." onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={m.isPending || name.trim().length < 2 || pw.length < 8} onClick={() => m.mutate()}>{m.isPending ? 'Creating' : 'Create account'}</Button></>}>
      <div className="space-y-4">
        <Field label="Name shown at sign-in"><input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} maxLength={60} /></Field>
        <Field label="Password" hint="At least 8 characters. They can change it later in Settings."><input type="text" value={pw} onChange={(e) => setPw(e.target.value)} className={inputCls} autoComplete="new-password" /></Field>
        <Field label="Email (optional)" hint="Kept on the account for your records; sign-in never asks for it."><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} /></Field>
        <Field label="Role"><select value={role} onChange={(e) => setRole(e.target.value as typeof role)} className={inputCls}><option value="member">Member</option><option value="admin">Admin (can manage people)</option></select></Field>
        {m.isError && <Notice tone="bear">{(m.error as Error).message === 'name_taken' ? 'Someone already has that name.' : (m.error as Error).message}</Notice>}
      </div>
    </Modal>
  );
}

function EditDialog({ p, self, onClose }: { p: PersonRow; self: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(p.name);
  const [pw, setPw] = useState('');
  const [role, setRole] = useState(p.role);
  const m = useMutation({
    mutationFn: () => adminCall({ action: 'update', id: p.id, ...(name !== p.name ? { name } : {}), ...(pw ? { password: pw } : {}), ...(role !== p.role ? { role } : {}) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-people'] });
      void qc.invalidateQueries({ queryKey: ['people-directory'] });
      onClose();
    },
  });
  return (
    <Modal title={`Edit ${p.name}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={m.isPending || name.trim().length < 2 || (!!pw && pw.length < 8)} onClick={() => m.mutate()}>{m.isPending ? 'Saving' : 'Save'}</Button></>}>
      <div className="space-y-4">
        <Field label="Name shown at sign-in"><input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} maxLength={60} /></Field>
        <Field label="New password" hint="Leave empty to keep the current one. At least 8 characters."><input type="text" value={pw} onChange={(e) => setPw(e.target.value)} className={inputCls} autoComplete="new-password" /></Field>
        {!self && <Field label="Role"><select value={role} onChange={(e) => setRole(e.target.value as typeof role)} className={inputCls}><option value="member">Member</option><option value="admin">Admin</option></select></Field>}
        {m.isError && <Notice tone="bear">{(m.error as Error).message === 'name_taken' ? 'Someone already has that name.' : (m.error as Error).message}</Notice>}
      </div>
    </Modal>
  );
}
