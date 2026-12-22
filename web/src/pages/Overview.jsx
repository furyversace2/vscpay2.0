import React, { useEffect, useState } from 'react';
import { api, brl, fmtDateTime } from '../api.js';
import { Alert, Card, Empty, SectionTitle, Spinner, StatCard, StatusChip, VolumeChart } from '../ui.jsx';

export default function Overview({ onNavigate }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get('/api/app/overview');
      setData(res);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 py-16 text-sm text-slate-400">
        <Spinner /> Carregando painel…
      </div>
    );
  }
  if (error && !data) {
    return (
      <Alert tone="error">
        {error}{' '}
        <button className="ml-2 underline" onClick={load}>
          Tentar novamente
        </button>
      </Alert>
    );
  }
  if (!data) return null;

  const s = data.summary;
  const chart = (data.chart || []).map((d) => ({
    date: d.day,
    in_cents: Number(d.inflow_cents || 0),
    out_cents: Number(d.outflow_cents || 0),
  }));
  const configured = data.provider?.configured;

  return (
    <div>
      <SectionTitle
        title="Visão geral"
        subtitle="Acompanhe saldos, recebimentos Pix e movimentações da sua conta em tempo real."
        action={
          <button className="btn-ghost" onClick={load} disabled={loading}>
            {loading ? <Spinner /> : '↻'} Atualizar
          </button>
        }
      />

      {!configured && (
        <div className="mb-5">
          <Alert tone="warning">
            <strong>Provedor financeiro não configurado.</strong> As cobranças Pix e os saques reais dependem das
            credenciais do provedor (Asaas).{' '}
            <button className="font-semibold underline" onClick={() => onNavigate?.('settings')}>
              Configurar agora
            </button>
          </Alert>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <StatCard label="Saldo disponível" value={brl(s.available_cents)} hint="Livre para saque imediato" accent="emerald" icon="◈" />
        <StatCard label="Saldo pendente" value={brl(s.pending_cents)} hint="Cobranças aguardando pagamento" accent="amber" icon="◷" />
        <StatCard label="Total recebido" value={brl(s.total_received_cents)} hint={`${s.payments_count || 0} cobrança(s)`} accent="violet" icon="↑" />
        <StatCard label="Total sacado" value={brl(s.total_withdrawn_cents)} hint={`${s.withdrawals_count || 0} saque(s)`} accent="azure" icon="↓" />
        <StatCard label="Transações" value={String(s.transactions_count ?? 0)} hint="Registros no histórico" accent="violet" icon="≡" />
        <StatCard label="Saques em processamento" value={brl(s.pending_withdrawals_cents)} hint="Aguardando confirmação do provedor" accent="rose" icon="↻" />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-5">
        <Card className="p-5 xl:col-span-3">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Fluxo financeiro · últimos 14 dias</h2>
          </div>
          <VolumeChart data={chart} />
        </Card>

        <Card className="p-5 xl:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Últimas transações</h2>
            <button className="text-xs font-medium text-violet-300 hover:underline" onClick={() => onNavigate?.('payments')}>
              Ver cobranças
            </button>
          </div>
          {(data.recent_transactions || []).length === 0 ? (
            <Empty>Nenhuma movimentação registrada ainda.</Empty>
          ) : (
            <ul className="divide-y divide-white/[0.05]">
              {data.recent_transactions.map((t) => (
                <li key={t.id} className="flex items-center gap-3 py-2.5">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-sm font-bold ${
                      t.direction === 'in' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-azure-500/15 text-azure-400'
                    }`}
                  >
                    {t.direction === 'in' ? '↓' : '↑'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-100">{t.description || t.type}</p>
                    <p className="text-[11px] text-slate-500">{fmtDateTime(t.created_at)}</p>
                  </div>
                  <div className="text-right">
                    <p className={`text-sm font-semibold ${t.direction === 'in' ? 'text-emerald-300' : 'text-azure-400'}`}>
                      {t.direction === 'in' ? '+' : '−'} {brl(t.amount_cents)}
                    </p>
                    <StatusChip status={t.status} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-5">
        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Últimas cobranças Pix</h2>
            <button className="text-xs font-medium text-violet-300 hover:underline" onClick={() => onNavigate?.('payments')}>
              Gerenciar cobranças
            </button>
          </div>
          {(data.recent_payments || []).length === 0 ? (
            <Empty>Nenhuma cobrança criada. Crie a primeira na aba Cobranças.</Empty>
          ) : (
            <div className="overflow-x-auto scroll-thin">
              <table className="w-full min-w-[560px] text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500">
                    <th className="pb-2 font-medium">ID</th>
                    <th className="pb-2 font-medium">Descrição</th>
                    <th className="pb-2 font-medium">Valor</th>
                    <th className="pb-2 font-medium">Status</th>
                    <th className="pb-2 font-medium">Criada em</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {data.recent_payments.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2.5 font-mono text-xs text-slate-400">{p.id.slice(0, 14)}…</td>
                      <td className="py-2.5 text-slate-200">{p.description || '—'}</td>
                      <td className="py-2.5 font-semibold text-white">{brl(p.amount_cents)}</td>
                      <td className="py-2.5">
                        <StatusChip status={p.status} />
                      </td>
                      <td className="py-2.5 text-xs text-slate-400">{fmtDateTime(p.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
