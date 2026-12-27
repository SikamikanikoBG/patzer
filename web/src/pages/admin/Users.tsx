import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, KeyRound, Plus, Trash2, X } from 'lucide-react';
import { api } from '../../api';
import { useAuth } from '../../state/auth';
import { humanizeError } from '../../lib/errors';
import { LANGUAGES, type Language } from '../../lib/languages';
import InvitesSection from './Invites';

interface UserRow {
  id: number; username: string; role: 'admin' | 'user'; created_at: string;
  display_name: string; avatar_emoji: string; language: Language; audience: string;
  email: string | null; email_verified: number;
  invite_code: string | null; invite_note: string | null;
  // How the account was created, and whether a single sign-on identity is linked to it.
  created_via: 'password' | 'sso'; sso_linked: number;
}

export default function AdminUsers() {
  const { t } = useTranslation();
  const { user: me } = useAuth();
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [passwordFor, setPasswordFor] = useState<UserRow | null>(null);

  const { data } = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: () => api.get<{ users: UserRow[] }>('/api/admin/users'),
  });

  const del = useMutation({
    mutationFn: (id: number) => api.del(`/api/admin/users/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
      // The invite list names the accounts made with each invite.
      void qc.invalidateQueries({ queryKey: ['admin', 'invites'] });
    },
  });

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold">{t('admin.users')}</h1>
        <button onClick={() => setShowCreate(true)} className="btn-primary text-sm">
          <Plus className="h-4 w-4" /> {t('admin.newUser')}
        </button>
      </div>

      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-ink-50 text-xs uppercase tracking-wide text-ink-500 dark:bg-ink-900">
            <tr>
              <th className="px-4 py-2 text-left">{t('admin.colUser')}</th>
              <th className="px-4 py-2 text-left">{t('admin.role')}</th>
              <th className="px-4 py-2 text-left">{t('admin.colSignIn')}</th>
              <th className="px-4 py-2 text-left">{t('common.language')}</th>
              <th className="px-4 py-2 text-left">{t('admin.audience')}</th>
              <th className="px-4 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {(data?.users ?? []).map((u) => (
              <tr key={u.id} className="border-t border-ink-100 dark:border-ink-800">
                <td className="px-4 py-2">
                  <div className="flex items-center gap-2">
                    <span className="text-lg">{u.avatar_emoji}</span>
                    <div>
                      <div className="font-medium">{u.display_name}</div>
                      <div className="text-xs text-ink-500">@{u.username}</div>
                      {u.email && (
                        <div className="text-xs text-ink-400">
                          {u.email}
                          {!u.email_verified && <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">{t('admin.unverified')}</span>}
                        </div>
                      )}
                      {u.invite_code && (
                        <div className="text-xs text-ink-400">{t('admin.invitedVia', { label: u.invite_note || u.invite_code })}</div>
                      )}
                    </div>
                  </div>
                </td>
                <td className="px-4 py-2">
                  <span className={`badge ${u.role === 'admin' ? 'bg-accent-100 text-accent-700' : 'bg-ink-100 text-ink-600 dark:bg-ink-700 dark:text-ink-200'}`}>
                    {t(u.role === 'admin' ? 'admin.roleAdmin' : 'admin.roleUser')}
                  </span>
                </td>
                <td className="px-4 py-2">
                  {u.created_via === 'sso' ? (
                    <span className="badge bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300" title={t('admin.signInSsoHint')}>
                      {t('admin.signInSso')}
                    </span>
                  ) : (
                    <span className="badge bg-ink-100 text-ink-600 dark:bg-ink-700 dark:text-ink-200" title={t('admin.signInPasswordHint')}>
                      {t('admin.signInPassword')}
                    </span>
                  )}
                  {u.created_via !== 'sso' && !!u.sso_linked && (
                    <div className="mt-0.5 text-xs text-ink-400">{t('admin.ssoLinked')}</div>
                  )}
                </td>
                <td className="px-4 py-2 uppercase text-xs">{u.language}</td>
                <td className="px-4 py-2 capitalize">{u.audience}</td>
                <td className="whitespace-nowrap px-4 py-2 text-right">
                  {/* An account made by single sign-on has no password of its own. */}
                  {u.created_via !== 'sso' && (
                    <button
                      onClick={() => setPasswordFor(u)}
                      title={t('admin.setPassword')}
                      aria-label={`${t('admin.setPassword')}: ${u.display_name}`}
                      className="btn-ghost p-1.5"><KeyRound className="h-4 w-4" /></button>
                  )}
                  {me?.id !== u.id && (
                    <button
                      onClick={() => { if (confirm(t('admin.deleteConfirm', { name: u.display_name }))) del.mutate(u.id); }}
                      className="btn-ghost p-1.5 text-bad"><Trash2 className="h-4 w-4" /></button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <InvitesSection />

      {passwordFor && <SetPasswordModal user={passwordFor} self={passwordFor.id === me?.id} onClose={() => setPasswordFor(null)} />}
      {showCreate && <CreateUserModal onClose={() => setShowCreate(false)} onCreated={() => qc.invalidateQueries({ queryKey: ['admin', 'users'] })} />}
    </div>
  );
}

/** For a forgotten password when Patzer can't send email: the admin picks a new
 *  one and passes it on. */
function SetPasswordModal({ user, self, onClose }: { user: UserRow; self: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(true);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState('');
  const ok = password.length >= 10;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true); setErr('');
    try {
      await api.patch(`/api/admin/users/${user.id}`, { password });
      setDone(true);
    } catch (e2) { setErr(humanizeError(e2, t)); }
    finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <form onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="set-password-title" className="card w-full max-w-md p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id="set-password-title" className="min-w-0 truncate text-lg font-semibold">{t('admin.setPassword')}: {user.display_name}</h2>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="btn-ghost p-1.5"><X className="h-4 w-4" /></button>
        </div>
        {done ? (
          <div className="space-y-4">
            <p role="status" className="text-sm">{t(self ? 'admin.passwordSetSelf' : 'admin.passwordSet', { name: user.display_name })}</p>
            {!self && <p className="select-all break-all rounded-lg bg-ink-50 px-3 py-2 font-mono text-base dark:bg-ink-900">{password}</p>}
            <div className="flex justify-end"><button type="button" autoFocus onClick={onClose} className="btn-primary">{t('common.close')}</button></div>
          </div>
        ) : (
          <div className="space-y-3">
            <label className="block text-sm font-medium" htmlFor="set-password-input">{t('auth.newPassword')}</label>
            <div className="relative">
              <input
                id="set-password-input"
                className="input pr-11"
                type={visible ? 'text' : 'password'}
                autoComplete="new-password"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                maxLength={200}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button type="button" onClick={() => setVisible(!visible)} aria-label={t(visible ? 'admin.hidePassword' : 'admin.showPassword')} className="absolute inset-y-0 right-0 px-3 text-ink-400 hover:text-ink-700 dark:hover:text-ink-200">
                {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <p className={`text-xs ${password && !ok ? 'text-bad' : 'text-ink-400'}`}>{t('auth.passwordHint')}</p>
            <p className="text-sm text-ink-500">{t(self ? 'admin.setPasswordHelpSelf' : 'admin.setPasswordHelp', { name: user.display_name })}</p>
            {err && <div role="alert" className="text-sm text-bad">{err}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={onClose} className="btn-ghost">{t('common.cancel')}</button>
              <button type="submit" disabled={!ok || busy} className="btn-primary">{t('auth.setNewPassword')}</button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}

function CreateUserModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    username: '', password: '', display_name: '', email: '',
    role: 'user' as 'user' | 'admin',
    language: 'en' as Language,
    audience: 'beginner' as 'kid' | 'beginner' | 'intermediate' | 'advanced',
    coach_behavior: 'on_demand' as 'silent' | 'on_demand' | 'always_on_pedagogical',
    avatar_emoji: '♟', tts_enabled: false,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // Mirror the server schema (admin.ts createUserSchema) so the form can't
  // submit a payload that will only bounce as `invalid_input`. The previous
  // gate allowed 6-char passwords while the server demanded 10 — that exact
  // mismatch was the "invalid_input but which idk" bug.
  const usernameOk = form.username.trim().length >= 2;
  const passwordOk = form.password.length >= 10;
  const displayOk = form.display_name.trim().length >= 1;
  const canSubmit = usernameOk && passwordOk && displayOk && !busy;

  async function submit() {
    if (!canSubmit) return;
    setBusy(true); setErr('');
    try {
      await api.post('/api/admin/users', form);
      onCreated(); onClose();
    } catch (e) { setErr(humanizeError(e, t)); }
    finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="card w-full max-w-md p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{t('admin.newUser')}</h2>
          <button onClick={onClose} className="btn-ghost p-1.5"><X className="h-4 w-4" /></button>
        </div>
        <div className="grid gap-3">
          <input className="input" placeholder={t('common.username')} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <div>
            <input className="input" type="password" placeholder={t('common.password')} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <p className={`mt-1 text-xs ${form.password.length > 0 && !passwordOk ? 'text-bad' : 'text-ink-400'}`}>{t('auth.passwordHint')}</p>
          </div>
          <input className="input" placeholder={t('common.displayName')} value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
          <input className="input" type="email" placeholder={`${t('common.email')} ${t('common.optional')}`} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as never })}>
              <option value="user">{t('admin.roleUser')}</option>
              <option value="admin">{t('admin.roleAdmin')}</option>
            </select>
            <select className="input" value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value as Language })}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.native}</option>)}
            </select>
            <select className="input" value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value as never })}>
              <option value="kid">{t('settings.audienceLevel.kid')}</option>
              <option value="beginner">{t('settings.audienceLevel.beginner')}</option>
              <option value="intermediate">{t('settings.audienceLevel.intermediate')}</option>
              <option value="advanced">{t('settings.audienceLevel.advanced')}</option>
            </select>
            <select className="input" value={form.coach_behavior} onChange={(e) => setForm({ ...form, coach_behavior: e.target.value as never })}>
              <option value="silent">{t('coach.behavior.silent')}</option>
              <option value="on_demand">{t('coach.behavior.on_demand')}</option>
              <option value="always_on_pedagogical">{t('coach.behavior.always_on_pedagogical')}</option>
            </select>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.tts_enabled} onChange={(e) => setForm({ ...form, tts_enabled: e.target.checked })} />
            {t('settings.ttsEnable')}
          </label>
          {err && <div className="text-sm text-bad">{err}</div>}
          <div className="flex justify-end gap-2 pt-2">
            <button onClick={onClose} className="btn-ghost">{t('common.cancel')}</button>
            <button onClick={submit} disabled={!canSubmit} className="btn-primary">
              {t('admin.createUser')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
