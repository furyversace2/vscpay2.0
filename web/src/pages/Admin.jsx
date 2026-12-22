import React, { useCallback, useEffect, useState } from 'react';
import { adminApi, setAdminToken, brl, fmtDateTime } from '../api.js';
import { Alert, Card, Empty, Logo, SectionTitle, Spinner, StatCard, StatusChip } from '../ui.jsx';

const TABS = [
  { id: 'overview', label: 'Visão geral' },
  { id: 'users', label: 'Usuários' },
  { id: 'payments', label: 'Pagamentos' },
  { id: 'withdrawals', label: 'Saques' },
  { id: 'transactions', label: 'Transações' },
  { id: 'balances', label: 'Saldos' },
  { id: 'apiKeys', label: 'API Keys' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'audit', label: 'Auditoria' },
  { id: 'settings', label: 'Configurações' },
  { id: 'services', label: 'Serviços & Erros' },
];

function Table({ head, children }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead>
          <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-slate-500">
            {head.map((h) => (
              <th key={h} className="pb-2.5 pr-4 font-semibold last:pr-0">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.04]">{children}</tbody>
      </table>
    </div>
  );
}

export default function Admin({ admin, onExit }) {
  const [tab, setTab] = useState('overview');
  const [data, setData] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [flash, setFlash] = useState(null);
  const [busyAction, setBusyAction] = useState(null);

  const authFail = useCallback(
    (err) => {
      if (err?.status === 401) {
        setAdminToken(null);
        onExit();
        return true;
      }
      return false;
    },
    [onExit],
  );

  const load = useCallback(
    async (which) => {
      setError(null);
      setLoading(true);
      try {
        let res;
        switch (which) {
          case 'overview': {
            const [ov, svc] = await Promise.all([
              adminApi.get('/api/admin/overview'),
              adminApi.get('/api/admin/services'),
            ]);
            res = { overview: ov, services: svc };
            break;
          }
          case 'users':
            res = await adminApi.get('/api/admin/users');
            break;
          case 'payments':
            res = await adminApi.get('/api/admin/payments');
            break;
          case 'withdrawals':
            res = await adminApi.get('/api/admin/withdrawals');
            break;
          case 'transactions':
            res = await adminApi.get('/api/admin/transactions');
            break;
          case 'balances':
            res = await adminApi.get('/api/admin/balances');
            break;
          case 'apiKeys':
            res = await adminApi.get('/api/admin/api-keys');
            break;
          case 'webhooks':
            res = await adminApi.get('/api/admin/webhooks');
            break;
          case 'audit': {
            const [audit, authLogs] = await Promise.all([
              adminApi.get('/api/admin/audit-logs'),
              adminApi.get('/api/admin/auth-logs'),
            ]);
            res = { audit_logs: audit.audit_logs, auth_logs: authLogs.auth_logs };
            break;
          }
          case 'settings': {
            const [settings, provider] = await Promise.all([
              adminApi.get('/api/admin/settings'),
              adminApi.get('/api/admin/provider'),
            ]);
            res = { settings, provider: provider.provider };
            break;
          }
          case 'services': {
            const [svc, errs] = await Promise.all([
              adminApi.get('/api/admin/services'),
              adminApi.get('/api/admin/errors'),
            ]);
            res = { services: svc, errors: errs };
            break;
          }
          default:
            res = {};
        }
        setData((d) => ({ ...d, [which]: res }));
      } catch (err) {
        if (!authFail(err)) setError(err.message || 'Falha ao carregar dados.');
      } finally {
        setLoading(false);
      }
    },
    [authFail],
  );

  useEffect(() => {
    load(tab);
  }, [tab, load]);

  async function runAction(key, fn) {
    setError(null);
    setFlash(null);
    setBusyAction(key);
    try {
      const msg = await fn();
      if (msg) setFlash(msg);
      await load(tab);
    } catch (err) {
      if (!authFail(err)) setError(err.message || 'Falha na operação.');
    } finally {
      setBusyAction(null);
    }
  }

  async function logout() {
    try {
      await adminApi.post('/api/admin/auth/logout', {});
    } catch {
      /* ignora */
    }
    setAdminToken(null);
    onExit();
  }

  async function logoutAll() {
    setBusyAction('logout-all');
    try {
      await adminApi.post('/api/admin/auth/logout-all', {});
    } catch {
      /* ignora */
    }
    setAdminToken(null);
    onExit();
  }

  const current = data[tab];

  return (
    <div className="min-h-screen bg-ink-950 text-slate-100">
      <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-ink-950/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Logo />
            <span className="rounded-full bg-violet-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violet-300 ring-1 ring-inset ring-violet-500/30">
              Super Admin
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="hidden text-slate-400 sm:inline">{admin?.email}</span>
            <button className="btn-secondary !px-3 !py-1.5 !text-xs" onClick={logoutAll} disabled={busyAction === 'logout-all'}>
              Encerrar todas as sessões
            </button>
            <button className="btn-secondary !px-3 !py-1.5 !text-xs" onClick={logout}>
              Sair
            </button>
          </div>
        </div>
        <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2 sm:px-6">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                tab === t.id
                  ? 'bg-violet-600/25 text-white ring-1 ring-inset ring-violet-500/30'
                  : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6">
        {error && (
          <div className="mb-4">
            <Alert tone="error">{error}</Alert>
          </div>
        )}
        {flash && (
          <div className="mb-4">
            <Alert tone="success">{flash}</Alert>
          </div>
        )}

        {tab === 'overview' && (
          <OverviewTab data={current} loading={loading} />
        )}
        {tab === 'users' && (
          <UsersTab
            data={current}
            loading={loading}
            busyAction={busyAction}
            runAction={runAction}
          />
        )}
        {tab === 'payments' && (
          <PaymentsTab data={current} loading={loading} busyAction={busyAction} runAction={runAction} />
        )}
        {tab === 'withdrawals' && (
          <WithdrawalsTab data={current} loading={loading} busyAction={busyAction} runAction={runAction} />
        )}
        {tab === 'transactions' && <TransactionsTab data={current} loading={loading} />}
        {tab === 'balances' && <BalancesTab data={current} loading={loading} />}
        {tab === 'apiKeys' && <ApiKeysTab data={current} loading={loading} busyAction={busyAction} runAction={runAction} />}
        {tab === 'webhooks' && <WebhooksTab data={current} loading={loading} />}
        {tab === 'audit' && <AuditTab data={current} loading={loading} />}
        {tab === 'settings' && <SettingsTab data={current} loading={loading} runAction={runAction} />}
        {tab === 'services' && <ServicesTab data={current} loading={loading} />}
      </main>
    </div>
  );
}

function Loading() {
  return (
    <div className="flex items-center justify-center py-12 text-sm text-slate-400">
      <Spinner className="mr-2" /> Carregando…
    </div>
  );
}

// ------------------------- Visão geral -------------------------
function OverviewTab({ data, loading }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const ov = data.overview;
  const services = data.services?.services || [];
  return (
    <>
      <SectionTitle title="Visão geral administrativa" subtitle="Contadores globais da plataforma e estado dos serviços." />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard label="Usuários" value={ov.counts.users} hint={`${ov.counts.blocked_users} bloqueado(s)`} icon="◉" />
        <StatCard label="Pagamentos" value={ov.counts.payments} hint={`Volume ${brl(ov.totals.payments_volume)}`} accent="azure" icon="⬡" />
        <StatCard label="Saques" value={ov.counts.withdrawals} hint={`Volume ${brl(ov.totals.withdrawals_volume)}`} accent="amber" icon="⇪" />
        <StatCard label="Transações" value={ov.counts.transactions} hint={`${ov.counts.api_keys} API key(s) ativa(s)`} accent="emerald" icon="⇄" />
      </div>
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Saldo disponível dos usuários</p>
          <p className="mt-1.5 text-xl font-bold text-white">{brl(ov.totals.user_available_balance)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Saldo pendente dos usuários</p>
          <p className="mt-1.5 text-xl font-bold text-white">{brl(ov.totals.user_pending_balance)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Webhooks cadastrados</p>
          <p className="mt-1.5 text-xl font-bold text-white">{ov.counts.webhooks}</p>
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="mb-3 text-sm font-bold text-white">Serviços do backend</h2>
          <ul className="space-y-2">
            {services.map((s) => (
              <li key={s.name} className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] px-3 py-2 text-xs">
                <span className="text-slate-200">{s.name}</span>
                <span className="text-right text-slate-400">
                  <span
                    className={`mr-2 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      s.status === 'operational' || s.status === 'configured'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : s.status === 'degraded'
                          ? 'bg-amber-500/15 text-amber-300'
                          : 'bg-slate-500/15 text-slate-400'
                    }`}
                  >
                    {s.status}
                  </span>
                  {s.detail}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="mb-3 text-sm font-bold text-white">Usuários recentes</h2>
          <Table head={['E-mail', 'Papel', 'Criado', 'Status']}>
            {ov.recent_users.map((u) => (
              <tr key={u.id}>
                <td className="py-2 pr-4 text-slate-200">{u.email}</td>
                <td className="py-2 pr-4 text-slate-400">{u.role}</td>
                <td className="py-2 pr-4 text-slate-400">{fmtDateTime(u.created_at)}</td>
                <td className="py-2 text-slate-400">{u.blocked_at ? 'Bloqueado' : 'Ativo'}</td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}

// ------------------------- Usuários -------------------------
function UsersTab({ data, loading, busyAction, runAction }) {
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(null);
  const [detail, setDetail] = useState({});
  const [permDraft, setPermDraft] = useState({});

  if (loading && !data) return <Loading />;
  if (!data) return null;
  const users = (data.users || []).filter((u) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (u.email || '').toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q);
  });
  const keys = data.permission_keys || [];

  async function toggleDetail(u) {
    if (expanded === u.id) {
      setExpanded(null);
      return;
    }
    setExpanded(u.id);
    if (!detail[u.id]) {
      try {
        const res = await adminApi.get(`/api/admin/users/${u.id}`);
        setDetail((d) => ({ ...d, [u.id]: res }));
        setPermDraft((d) => ({ ...d, [u.id]: { ...res.user.permissions } }));
      } catch {
        /* erro exibido globalmente na próxima ação */
      }
    } else {
      setPermDraft((d) => ({ ...d, [u.id]: d[u.id] || { ...u.permissions } }));
    }
  }

  function block(u) {
    const reason = window.prompt(`Motivo do bloqueio de ${u.email}:`, 'Bloqueado pelo Super Admin');
    if (reason === null) return;
    runAction(`block:${u.id}`, async () => {
      await adminApi.post(`/api/admin/users/${u.id}/block`, { reason });
      return `Usuário ${u.email} bloqueado.`;
    });
  }

  function unblock(u) {
    runAction(`unblock:${u.id}`, async () => {
      await adminApi.post(`/api/admin/users/${u.id}/unblock`, {});
      return `Usuário ${u.email} desbloqueado.`;
    });
  }

  function revokeSessions(u) {
    runAction(`revoke:${u.id}`, async () => {
      const res = await adminApi.post(`/api/admin/users/${u.id}/revoke-sessions`, {});
      return `${res.revoked || 0} sessão(ões) revogada(s) para ${u.email}.`;
    });
  }

  function savePermissions(u) {
    runAction(`perms:${u.id}`, async () => {
      await adminApi.put(`/api/admin/users/${u.id}/permissions`, { permissions: permDraft[u.id] || u.permissions });
      setDetail((d) => ({ ...d, [u.id]: null }));
      return 'Permissões atualizadas.';
    });
  }

  return (
    <>
      <SectionTitle
        title="Usuários"
        subtitle="Bloqueio/desbloqueio, permissões e sessões. O Super Admin não altera saldos."
        action={
          <input
            className="input !w-64"
            placeholder="Buscar por nome ou e-mail"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        }
      />
      <Card className="p-4">
        {users.length === 0 ? (
          <Empty>Nenhum usuário encontrado.</Empty>
        ) : (
          <Table head={['E-mail', 'Nome', 'Origem', 'Saldo disp.', 'Pendente', 'Status', 'Ações']}>
            {users.map((u) => (
              <React.Fragment key={u.id}>
                <tr>
                  <td className="py-2.5 pr-4">
                    <button className="text-left font-medium text-violet-300 hover:underline" onClick={() => toggleDetail(u)}>
                      {u.email}
                    </button>
                    <p className="text-[10px] text-slate-500">{u.role} · {u.email_verified ? 'e-mail verificado' : 'e-mail pendente'}</p>
                  </td>
                  <td className="py-2.5 pr-4 text-slate-300">{u.name || '—'}</td>
                  <td className="py-2.5 pr-4 text-slate-400">{u.provider}</td>
                  <td className="py-2.5 pr-4 text-slate-200">{u.balance.available !== null ? brl(u.balance.available) : '—'}</td>
                  <td className="py-2.5 pr-4 text-slate-400">{u.balance.pending !== null ? brl(u.balance.pending) : '—'}</td>
                  <td className="py-2.5 pr-4">
                    {u.blocked ? (
                      <span className="chip bg-rose-500/15 text-rose-300 ring-1 ring-inset ring-rose-500/25">Bloqueado</span>
                    ) : (
                      <span className="chip bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/25">Ativo</span>
                    )}
                  </td>
                  <td className="py-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {u.blocked ? (
                        <button
                          className="rounded-lg border border-emerald-500/30 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/10"
                          onClick={() => unblock(u)}
                          disabled={busyAction === `unblock:${u.id}`}
                        >
                          Desbloquear
                        </button>
                      ) : (
                        <button
                          className="rounded-lg border border-rose-500/30 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/10"
                          onClick={() => block(u)}
                          disabled={busyAction === `block:${u.id}`}
                        >
                          Bloquear
                        </button>
                      )}
                      <button
                        className="rounded-lg border border-white/10 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/[0.05]"
                        onClick={() => revokeSessions(u)}
                        disabled={busyAction === `revoke:${u.id}`}
                      >
                        Revogar sessões
                      </button>
                    </div>
                  </td>
                </tr>
                {expanded === u.id && (
                  <tr>
                    <td colSpan={7} className="bg-white/[0.02] px-4 py-3">
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div>
                          <p className="mb-2 text-xs font-semibold text-white">Permissões do usuário</p>
                          <div className="grid grid-cols-2 gap-1.5">
                            {keys.map((k) => {
                              const name = k.key || k;
                              const label = k.label || name;
                              const draft = permDraft[u.id] || u.permissions || {};
                              const checked = Boolean(draft[name]);
                              return (
                                <label key={name} className="flex items-center gap-2 rounded-lg border border-white/[0.06] px-2 py-1.5 text-xs text-slate-300">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) =>
                                      setPermDraft((d) => ({
                                        ...d,
                                        [u.id]: { ...(d[u.id] || u.permissions || {}), [name]: e.target.checked },
                                      }))
                                    }
                                  />
                                  {label}
                                </label>
                              );
                            })}
                          </div>
                          <button
                            className="btn-primary mt-3 !px-3 !py-1.5 !text-xs"
                            onClick={() => savePermissions(u)}
                            disabled={busyAction === `perms:${u.id}`}
                          >
                            Salvar permissões
                          </button>
                        </div>
                        <div>
                          <p className="mb-2 text-xs font-semibold text-white">Sessões ativas</p>
                          {detail[u.id]?.sessions?.length ? (
                            <ul className="space-y-1">
                              {detail[u.id].sessions.map((s) => (
                                <li key={s.id} className="rounded-lg border border-white/[0.06] px-2 py-1.5 text-[11px] text-slate-400">
                                  {fmtDateTime(s.created_at)} · expira {fmtDateTime(s.expires_at)} · IP {s.ip || '—'}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-xs text-slate-500">Nenhuma sessão ativa registrada.</p>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

// ------------------------- Pagamentos -------------------------
function PaymentsTab({ data, loading, busyAction, runAction }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const rows = data.payments || [];
  return (
    <>
      <SectionTitle
        title="Pagamentos"
        subtitle="Consulta global. “Sincronizar” apenas consulta o provedor — nunca marca pagamento como pago manualmente."
      />
      <Card className="p-4">
        {rows.length === 0 ? (
          <Empty>Nenhum pagamento registrado.</Empty>
        ) : (
          <Table head={['ID', 'Usuário', 'Valor', 'Status', 'Método', 'Criado', 'Ações']}>
            {rows.map((p) => (
              <tr key={p.id}>
                <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-400">{String(p.id).slice(0, 8)}…</td>
                <td className="py-2.5 pr-4 text-slate-300">{p.user_email || '—'}</td>
                <td className="py-2.5 pr-4 text-slate-100">{brl(p.amount)}</td>
                <td className="py-2.5 pr-4"><StatusChip status={p.status} /></td>
                <td className="py-2.5 pr-4 text-slate-400">{p.method || 'pix'}</td>
                <td className="py-2.5 pr-4 text-slate-400">{fmtDateTime(p.created_at)}</td>
                <td className="py-2.5">
                  <button
                    className="rounded-lg border border-white/10 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/[0.05]"
                    onClick={() =>
                      runAction(`syncp:${p.id}`, async () => {
                        const res = await adminApi.post(`/api/admin/payments/${p.id}/sync`, {});
                        return `Consulta no provedor concluída. Status atual: ${res.payment?.status || p.status}.`;
                      })
                    }
                    disabled={busyAction === `syncp:${p.id}`}
                  >
                    Sincronizar
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

// ------------------------- Saques -------------------------
function WithdrawalsTab({ data, loading, busyAction, runAction }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const rows = data.withdrawals || [];
  return (
    <>
      <SectionTitle
        title="Saques"
        subtitle="Consulta global. “Sincronizar” apenas consulta a transferência no provedor — nunca conclui saque manualmente."
      />
      <Card className="p-4">
        {rows.length === 0 ? (
          <Empty>Nenhum saque solicitado.</Empty>
        ) : (
          <Table head={['ID', 'Usuário', 'Valor', 'Status', 'Chave Pix', 'Solicitado', 'Ações']}>
            {rows.map((w) => (
              <tr key={w.id}>
                <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-400">{String(w.id).slice(0, 8)}…</td>
                <td className="py-2.5 pr-4 text-slate-300">{w.user_email || '—'}</td>
                <td className="py-2.5 pr-4 text-slate-100">{brl(w.amount)}</td>
                <td className="py-2.5 pr-4"><StatusChip status={w.status} /></td>
                <td className="py-2.5 pr-4 text-slate-400">{w.pix_key ? `${w.pix_key_type || 'pix'}: ${w.pix_key}` : '—'}</td>
                <td className="py-2.5 pr-4 text-slate-400">{fmtDateTime(w.created_at)}</td>
                <td className="py-2.5">
                  <button
                    className="rounded-lg border border-white/10 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/[0.05]"
                    onClick={() =>
                      runAction(`syncw:${w.id}`, async () => {
                        const res = await adminApi.post(`/api/admin/withdrawals/${w.id}/sync`, {});
                        return `Consulta de transferência concluída. Status atual: ${res.withdrawal?.status || w.status}.`;
                      })
                    }
                    disabled={busyAction === `syncw:${w.id}`}
                  >
                    Sincronizar
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

// ------------------------- Transações -------------------------
function TransactionsTab({ data, loading }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const rows = data.transactions || [];
  return (
    <>
      <SectionTitle title="Transações" subtitle="Registros de movimentação de todos os usuários." />
      <Card className="p-4">
        {rows.length === 0 ? (
          <Empty>Nenhuma transação registrada.</Empty>
        ) : (
          <Table head={['ID', 'Usuário', 'Tipo', 'Valor', 'Direção', 'Descrição', 'Data']}>
            {rows.map((t) => (
              <tr key={t.id}>
                <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-400">{String(t.id).slice(0, 8)}…</td>
                <td className="py-2.5 pr-4 text-slate-300">{t.user_email || '—'}</td>
                <td className="py-2.5 pr-4 text-slate-400">{t.type}</td>
                <td className="py-2.5 pr-4 text-slate-100">{brl(t.amount)}</td>
                <td className="py-2.5 pr-4 text-slate-400">{t.direction || '—'}</td>
                <td className="py-2.5 pr-4 text-slate-400">{t.description || '—'}</td>
                <td className="py-2.5 text-slate-400">{fmtDateTime(t.created_at)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

// ------------------------- Saldos -------------------------
function BalancesTab({ data, loading }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const rows = data.balances || [];
  return (
    <>
      <SectionTitle title="Saldos e contas" subtitle="Visão somente leitura. Alterações de saldo só ocorrem pelo fluxo financeiro real do provedor." />
      <Card className="p-4">
        {rows.length === 0 ? (
          <Empty>Nenhuma conta registrada.</Empty>
        ) : (
          <Table head={['Usuário', 'Disponível', 'Pendente', 'Total recebido', 'Total sacado', 'Atualizado']}>
            {rows.map((a) => (
              <tr key={a.id || a.user_id}>
                <td className="py-2.5 pr-4 text-slate-300">
                  {a.user_email || a.user_id}
                  {a.user_name ? <span className="block text-[10px] text-slate-500">{a.user_name}</span> : null}
                </td>
                <td className="py-2.5 pr-4 text-slate-100">{brl(a.available_balance)}</td>
                <td className="py-2.5 pr-4 text-slate-300">{brl(a.pending_balance)}</td>
                <td className="py-2.5 pr-4 text-slate-300">{brl(a.total_received)}</td>
                <td className="py-2.5 pr-4 text-slate-300">{brl(a.total_withdrawn)}</td>
                <td className="py-2.5 text-slate-400">{fmtDateTime(a.updated_at)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

// ------------------------- API Keys -------------------------
function ApiKeysTab({ data, loading, busyAction, runAction }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const rows = data.api_keys || [];
  return (
    <>
      <SectionTitle title="API Keys" subtitle="Chaves de integração dos usuários. O segredo/hash nunca é exibido aqui." />
      <Card className="p-4">
        {rows.length === 0 ? (
          <Empty>Nenhuma API Key criada.</Empty>
        ) : (
          <Table head={['Key ID', 'Usuário', 'Nome', 'Assinatura', 'Último uso', 'Status', 'Ações']}>
            {rows.map((k) => (
              <tr key={k.id}>
                <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-400">{k.key_id}</td>
                <td className="py-2.5 pr-4 text-slate-300">{k.user_email || '—'}</td>
                <td className="py-2.5 pr-4 text-slate-300">{k.name || '—'}</td>
                <td className="py-2.5 pr-4 text-slate-400">{k.require_signature ? 'Obrigatória' : 'Opcional'}</td>
                <td className="py-2.5 pr-4 text-slate-400">{fmtDateTime(k.last_used_at)}</td>
                <td className="py-2.5 pr-4">
                  {k.revoked_at ? (
                    <span className="chip bg-slate-500/15 text-slate-400 ring-1 ring-inset ring-slate-500/25">Revogada</span>
                  ) : (
                    <span className="chip bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/25">Ativa</span>
                  )}
                </td>
                <td className="py-2.5">
                  {!k.revoked_at && (
                    <button
                      className="rounded-lg border border-rose-500/30 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/10"
                      onClick={() =>
                        runAction(`revkey:${k.id}`, async () => {
                          if (!window.confirm(`Revogar a API Key "${k.name || k.key_id}"?`)) return null;
                          await adminApi.post(`/api/admin/api-keys/${k.id}/revoke`, {});
                          return 'API Key revogada.';
                        })
                      }
                      disabled={busyAction === `revkey:${k.id}`}
                    >
                      Revogar
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

// ------------------------- Webhooks -------------------------
function WebhooksTab({ data, loading }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const endpoints = data.endpoints || [];
  const deliveries = data.deliveries || [];
  return (
    <>
      <SectionTitle title="Webhooks" subtitle="Endpoints cadastrados e histórico de entregas assinadas." />
      <Card className="p-4">
        <h2 className="mb-3 text-sm font-bold text-white">Endpoints</h2>
        {endpoints.length === 0 ? (
          <Empty>Nenhum endpoint cadastrado.</Empty>
        ) : (
          <Table head={['Usuário', 'URL', 'Eventos', 'Ativo', 'Criado']}>
            {endpoints.map((w) => (
              <tr key={w.id}>
                <td className="py-2.5 pr-4 text-slate-300">{w.user_email || '—'}</td>
                <td className="max-w-[280px] truncate py-2.5 pr-4 font-mono text-[11px] text-slate-400">{w.url}</td>
                <td className="py-2.5 pr-4 text-slate-400">{w.events || '—'}</td>
                <td className="py-2.5 pr-4 text-slate-300">{w.active ? 'Sim' : 'Não'}</td>
                <td className="py-2.5 text-slate-400">{fmtDateTime(w.created_at)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card className="mt-4 p-4">
        <h2 className="mb-3 text-sm font-bold text-white">Últimas entregas</h2>
        {deliveries.length === 0 ? (
          <Empty>Nenhuma entrega registrada.</Empty>
        ) : (
          <Table head={['Evento', 'Status HTTP', 'Tentativas', 'Quando', 'Erro']}>
            {deliveries.map((d) => (
              <tr key={d.id}>
                <td className="py-2.5 pr-4 text-slate-300">{d.event || '—'}</td>
                <td className="py-2.5 pr-4 text-slate-300">{d.status_code ?? '—'}</td>
                <td className="py-2.5 pr-4 text-slate-400">{d.attempts ?? '—'}</td>
                <td className="py-2.5 pr-4 text-slate-400">{fmtDateTime(d.created_at || d.delivered_at)}</td>
                <td className="max-w-[240px] truncate py-2.5 text-rose-300">{d.error || '—'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

// ------------------------- Auditoria -------------------------
function AuditTab({ data, loading }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const audit = data.audit_logs || [];
  const authLogs = data.auth_logs || [];
  return (
    <>
      <SectionTitle title="Logs e auditoria" subtitle="Ações administrativas, autenticação e eventos registrados com IP e horário." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card className="p-4">
          <h2 className="mb-3 text-sm font-bold text-white">Auditoria</h2>
          {audit.length === 0 ? (
            <Empty>Nenhum registro de auditoria.</Empty>
          ) : (
            <Table head={['Quando', 'Ator', 'Ação', 'Entidade', 'IP']}>
              {audit.map((a) => (
                <tr key={a.id}>
                  <td className="py-2 pr-4 text-slate-400">{fmtDateTime(a.created_at)}</td>
                  <td className="py-2 pr-4 text-slate-300">{a.actor || '—'}</td>
                  <td className="py-2 pr-4 font-mono text-[11px] text-violet-300">{a.action}</td>
                  <td className="py-2 pr-4 text-slate-400">{a.entity || '—'}</td>
                  <td className="py-2 font-mono text-[11px] text-slate-500">{a.ip || '—'}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        <Card className="p-4">
          <h2 className="mb-3 text-sm font-bold text-white">Autenticação</h2>
          {authLogs.length === 0 ? (
            <Empty>Nenhum registro de autenticação.</Empty>
          ) : (
            <Table head={['Quando', 'Escopo', 'E-mail', 'Ação', 'Resultado', 'IP']}>
              {authLogs.map((a) => (
                <tr key={a.id}>
                  <td className="py-2 pr-4 text-slate-400">{fmtDateTime(a.created_at)}</td>
                  <td className="py-2 pr-4 text-slate-300">{a.scope || '—'}</td>
                  <td className="py-2 pr-4 text-slate-300">{a.email || '—'}</td>
                  <td className="py-2 pr-4 text-slate-400">{a.action}{a.detail ? ` · ${a.detail}` : ''}</td>
                  <td className="py-2 pr-4">
                    <span className={a.success ? 'text-emerald-300' : 'text-rose-300'}>{a.success ? 'Sucesso' : 'Falha'}</span>
                  </td>
                  <td className="py-2 font-mono text-[11px] text-slate-500">{a.ip || '—'}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

// ------------------------- Configurações / Provedor -------------------------
function SettingsTab({ data, loading, runAction }) {
  const [platform, setPlatform] = useState(null);
  const [providerForm, setProviderForm] = useState({
    provider: 'asaas',
    environment: 'sandbox',
    api_key: '',
    webhook_token: '',
    base_url: '',
    admin_password: '',
  });

  useEffect(() => {
    if (data?.settings?.platform) {
      setPlatform(data.settings.platform);
    }
    if (data?.provider?.provider) {
      setProviderForm((f) => ({
        ...f,
        provider: data.provider.provider || 'asaas',
        environment: data.provider.environment || 'sandbox',
      }));
    }
  }, [data]);

  if (loading && !data) return <Loading />;
  if (!data) return null;
  const settings = data.settings;
  const provider = data.provider || {};

  return (
    <>
      <SectionTitle
        title="Configurações da plataforma"
        subtitle="Configurações gerais, provedor financeiro (credenciais criptografadas) e estado de segurança."
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="mb-3 text-sm font-bold text-white">Plataforma</h2>
          {platform && (
            <div className="space-y-3">
              <label className="block">
                <span className="label">Nome da plataforma</span>
                <input
                  className="input"
                  value={platform.platform_name || ''}
                  onChange={(e) => setPlatform({ ...platform, platform_name: e.target.value })}
                />
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(platform.registration_open)}
                  onChange={(e) => setPlatform({ ...platform, registration_open: e.target.checked })}
                />
                Cadastro de novos usuários aberto
              </label>
              {settings?.registration_env_open === false && (
                <Alert tone="warning">
                  A variável ALLOW_REGISTRATION=false no servidor está fechando o cadastro, independentemente do painel.
                </Alert>
              )}
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(platform.maintenance_mode)}
                  onChange={(e) => setPlatform({ ...platform, maintenance_mode: e.target.checked })}
                />
                Modo manutenção
              </label>
              <button
                className="btn-primary"
                onClick={() =>
                  runAction('platform', async () => {
                    await adminApi.put('/api/admin/settings/platform', platform);
                    return 'Configurações da plataforma salvas.';
                  })
                }
              >
                Salvar plataforma
              </button>
            </div>
          )}
          <div className="mt-5 space-y-1.5 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-[11px] text-slate-400">
            <p><span className="text-slate-300">Senha admin:</span> {settings?.security?.admin_password_source}</p>
            <p><span className="text-slate-300">E-mail admin:</span> {settings?.security?.admin_email || '—'}</p>
            <p><span className="text-slate-300">E-mail 2FA:</span> {settings?.security?.email_provider || 'não configurado'}</p>
            <p><span className="text-slate-300">Sessão admin:</span> {settings?.security?.session_hours}h · código {settings?.security?.code_ttl_seconds}s · {settings?.security?.max_code_attempts} tentativas</p>
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="mb-3 text-sm font-bold text-white">Provedor financeiro</h2>
          <p className="mb-3 text-xs text-slate-400">
            Status: <span className="font-semibold text-slate-200">{provider.provider || '—'}</span> ·{' '}
            {provider.configured ? 'configurado' : 'não configurado'} · ambiente {provider.environment || '—'}
          </p>
          <div className="space-y-3">
            <label className="block">
              <span className="label">Provedor</span>
              <select className="input" value={providerForm.provider} onChange={(e) => setProviderForm({ ...providerForm, provider: e.target.value })}>
                <option value="asaas">Asaas</option>
              </select>
            </label>
            <label className="block">
              <span className="label">Ambiente</span>
              <select className="input" value={providerForm.environment} onChange={(e) => setProviderForm({ ...providerForm, environment: e.target.value })}>
                <option value="sandbox">Sandbox</option>
                <option value="production">Produção</option>
              </select>
            </label>
            <label className="block">
              <span className="label">API Key (deixe em branco para manter)</span>
              <input
                className="input"
                type="password"
                value={providerForm.api_key}
                onChange={(e) => setProviderForm({ ...providerForm, api_key: e.target.value })}
                placeholder="Nova API Key"
                autoComplete="off"
              />
            </label>
            <label className="block">
              <span className="label">Webhook token (deixe em branco para manter)</span>
              <input
                className="input"
                type="password"
                value={providerForm.webhook_token}
                onChange={(e) => setProviderForm({ ...providerForm, webhook_token: e.target.value })}
                placeholder="Novo token de webhook"
                autoComplete="off"
              />
            </label>
            <label className="block">
              <span className="label">Base URL (opcional)</span>
              <input
                className="input"
                value={providerForm.base_url}
                onChange={(e) => setProviderForm({ ...providerForm, base_url: e.target.value })}
                placeholder="https://api.asaas.com"
              />
            </label>
            <label className="block">
              <span className="label">Senha administrativa (reautenticação obrigatória)</span>
              <input
                className="input"
                type="password"
                value={providerForm.admin_password}
                onChange={(e) => setProviderForm({ ...providerForm, admin_password: e.target.value })}
                placeholder="Confirme sua senha para operação crítica"
                autoComplete="off"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                className="btn-primary"
                onClick={() =>
                  runAction('provider', async () => {
                    await adminApi.put('/api/admin/provider', {
                      provider: providerForm.provider,
                      asaas: {
                        environment: providerForm.environment,
                        api_key: providerForm.api_key || undefined,
                        webhook_token: providerForm.webhook_token || undefined,
                        base_url: providerForm.base_url || undefined,
                      },
                      admin_password: providerForm.admin_password,
                    });
                    setProviderForm((f) => ({ ...f, api_key: '', webhook_token: '', admin_password: '' }));
                    return 'Configuração do provedor salva.';
                  })
                }
              >
                Salvar provedor
              </button>
              <button
                className="btn-secondary"
                onClick={() =>
                  runAction('providertest', async () => {
                    const res = await adminApi.post('/api/admin/provider/test', {});
                    return res.ok ? `Conexão com o provedor OK. ${res.message || ''}` : `Teste falhou: ${res.message || 'sem detalhes'}`;
                  })
                }
              >
                Testar conexão
              </button>
            </div>
          </div>
        </Card>
      </div>
      {settings?.error && (
        <div className="mt-4">
          <Alert tone="info">Nenhuma operação administrativa altera saldos ou marca pagamentos/saques como concluídos manualmente.</Alert>
        </div>
      )}
    </>
  );
}

// ------------------------- Serviços & Erros -------------------------
function ServicesTab({ data, loading }) {
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const svc = data.services || {};
  const errors = data.errors?.errors || [];
  return (
    <>
      <SectionTitle title="Serviços do backend e erros" subtitle="Estado dos serviços e últimos erros registrados no servidor." />
      <Card className="p-4">
        <h2 className="mb-3 text-sm font-bold text-white">Serviços</h2>
        <ul className="space-y-2">
          {(svc.services || []).map((s) => (
            <li key={s.name} className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] px-3 py-2 text-xs">
              <span className="text-slate-200">{s.name}</span>
              <span className="text-right text-slate-400">
                <span
                  className={`mr-2 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    s.status === 'operational' || s.status === 'configured'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : s.status === 'degraded'
                        ? 'bg-amber-500/15 text-amber-300'
                        : 'bg-slate-500/15 text-slate-400'
                  }`}
                >
                  {s.status}
                </span>
                {s.detail}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[11px] text-slate-500">
          Uptime {Math.round(svc.uptime_seconds || 0)}s · {svc.memory_mb} MB RSS · Node {svc.node_version}
        </p>
      </Card>
      <Card className="mt-4 p-4">
        <h2 className="mb-3 text-sm font-bold text-white">Erros recentes</h2>
        {errors.length === 0 ? (
          <Empty>Nenhum erro registrado.</Empty>
        ) : (
          <Table head={['Quando', 'Método', 'Rota', 'Status', 'Mensagem']}>
            {errors.map((e, i) => (
              <tr key={e.id || i}>
                <td className="py-2 pr-4 text-slate-400">{fmtDateTime(e.at || e.created_at)}</td>
                <td className="py-2 pr-4 text-slate-300">{e.method || '—'}</td>
                <td className="py-2 pr-4 font-mono text-[11px] text-slate-400">{e.path || e.route || '—'}</td>
                <td className="py-2 pr-4 text-slate-300">{e.status || '—'}</td>
                <td className="max-w-[320px] truncate py-2 text-rose-300">{e.message || '—'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
