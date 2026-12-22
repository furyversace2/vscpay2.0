import React, { useCallback, useEffect, useState } from 'react';
import { api, brl, fmtDateTime, parseAmountToCents } from '../api.js';
import { Alert, Card, Empty, Field, SectionTitle, Spinner, StatusChip } from '../ui.jsx';

const FILTERS = [
  { id: '', label: 'Todas' },
  { id: 'pending', label: 'Pendentes' },
  { id: 'paid', label: 'Pagas' },
  { id: 'expired', label: 'Expiradas' },
];

function CopyButton({ text, label = 'Copiar' }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }
  return (
    <button type="button" className="btn-ghost shrink-0 px-3 py-1.5 text-xs" onClick={copy}>
      {copied ? '✓ Copiado' : label}
    </button>
  );
}

export default function Payments() {
  const [payments, setPayments] = useState([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [form, setForm] = useState({ amount: '', description: '', external_id: '', expires: '3600' });
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState(null);

  const [selected, setSelected] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (statusFilter = filter) => {
    setLoading(true);
    setError(null);
    try {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const res = await api.get(`/api/app/payments${qs}`);
      setPayments(res.data || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    load(filter);
  }, [filter, load]);

  // Atualiza automaticamente a cobrança aberta enquanto estiver pendente.
  useEffect(() => {
    if (!selected || selected.status !== 'pending') return undefined;
    const timer = setInterval(async () => {
      try {
        const res = await api.get(`/api/app/payments/${selected.id}`);
        setSelected(res.data);
        setPayments((list) => list.map((p) => (p.id === res.data.id ? res.data : p)));
      } catch {
        /* silencioso no polling */
      }
    }, 6000);
    return () => clearInterval(timer);
  }, [selected]);

  async function refreshSelected() {
    if (!selected) return;
    setRefreshing(true);
    try {
      const res = await api.get(`/api/app/payments/${selected.id}`);
      setSelected(res.data);
      setPayments((list) => list.map((p) => (p.id === res.data.id ? res.data : p)));
    } catch (e) {
      setFormError(e.message);
    } finally {
      setRefreshing(false);
    }
  }

  async function create(e) {
    e.preventDefault();
    setFormError(null);
    const cents = parseAmountToCents(form.amount);
    if (!Number.isFinite(cents) || cents < 100) {
      setFormError('Informe um valor válido a partir de R$ 1,00 (ex.: 25,90).');
      return;
    }
    setCreating(true);
    try {
      const payload = {
        amount_cents: cents,
        description: form.description || undefined,
        external_id: form.external_id || undefined,
        expires_in_seconds: Number(form.expires) || 3600,
      };
      const res = await api.post('/api/app/payments', payload);
      setSelected(res.data);
      setForm({ amount: '', description: '', external_id: '', expires: form.expires });
      setFilter('');
      await load('');
    } catch (err) {
      setFormError(err.message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div>
      <SectionTitle
        title="Cobranças Pix"
        subtitle="Crie cobranças Pix reais via provedor configurado, acompanhe o status e compartilhe o QR Code ou o código copia e cola."
      />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <Card className="p-5 xl:col-span-2">
          <h2 className="text-sm font-semibold text-white">Nova cobrança</h2>
          <p className="mt-1 text-xs text-slate-400">O QR Code e o copia e cola são gerados pelo provedor financeiro.</p>
          {formError && (
            <div className="mt-3">
              <Alert tone="error">{formError}</Alert>
            </div>
          )}
          <form className="mt-4 space-y-3.5" onSubmit={create}>
            <Field label="Valor (R$)">
              <input
                className="input"
                inputMode="decimal"
                placeholder="Ex.: 49,90"
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
              />
            </Field>
            <Field label="Descrição (opcional)">
              <input
                className="input"
                placeholder="Ex.: Pedido #1234"
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Expira em">
                <select
                  className="input"
                  value={form.expires}
                  onChange={(e) => setForm((f) => ({ ...f, expires: e.target.value }))}
                >
                  <option value="900">15 minutos</option>
                  <option value="1800">30 minutos</option>
                  <option value="3600">1 hora</option>
                  <option value="21600">6 horas</option>
                  <option value="86400">24 horas</option>
                </select>
              </Field>
              <Field label="ID externo (opcional)" hint="Evita duplicidade">
                <input
                  className="input"
                  placeholder="pedido-123"
                  value={form.external_id}
                  onChange={(e) => setForm((f) => ({ ...f, external_id: e.target.value }))}
                />
              </Field>
            </div>
            <button className="btn-primary w-full" type="submit" disabled={creating}>
              {creating && <Spinner />} Gerar cobrança Pix
            </button>
          </form>
        </Card>

        <Card className="p-5 xl:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-white">Histórico de cobranças</h2>
            <div className="flex items-center gap-1 rounded-xl border border-white/[0.06] bg-white/[0.02] p-1">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFilter(f.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    filter === f.id ? 'bg-violet-600/30 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="mt-3">
              <Alert tone="error">{error}</Alert>
            </div>
          )}

          <div className="mt-3">
            {loading && payments.length === 0 ? (
              <div className="flex items-center gap-2 py-10 text-sm text-slate-400">
                <Spinner /> Carregando cobranças…
              </div>
            ) : payments.length === 0 ? (
              <Empty>Nenhuma cobrança {filter ? 'com este status' : 'criada ainda'}.</Empty>
            ) : (
              <div className="overflow-x-auto scroll-thin">
                <table className="w-full min-w-[620px] text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500">
                      <th className="pb-2 font-medium">Cobrança</th>
                      <th className="pb-2 font-medium">Valor</th>
                      <th className="pb-2 font-medium">Status</th>
                      <th className="pb-2 font-medium">Criada em</th>
                      <th className="pb-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2.5 pr-3">
                          <p className="text-slate-100">{p.description || 'Sem descrição'}</p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {p.id.slice(0, 16)}…{p.external_id ? ` · ext: ${p.external_id}` : ''}
                          </p>
                        </td>
                        <td className="py-2.5 font-semibold text-white">{brl(p.amount_cents)}</td>
                        <td className="py-2.5">
                          <StatusChip status={p.status} />
                        </td>
                        <td className="py-2.5 text-xs text-slate-400">{fmtDateTime(p.created_at)}</td>
                        <td className="py-2.5 text-right">
                          <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => { setFormError(null); setSelected(p); }}>
                            {p.status === 'pending' ? 'Ver QR Code' : 'Detalhes'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>
      </div>

      {selected && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 backdrop-blur-sm sm:items-center"
          onClick={(e) => { if (e.target === e.currentTarget) setSelected(null); }}
        >
          <div className="panel max-h-[92vh] w-full max-w-lg overflow-y-auto p-6 scroll-thin">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">Cobrança Pix</p>
                <h3 className="mt-0.5 text-2xl font-bold text-white">{brl(selected.amount_cents)}</h3>
                {selected.description && <p className="mt-1 text-sm text-slate-400">{selected.description}</p>}
              </div>
              <div className="flex flex-col items-end gap-2">
                <StatusChip status={selected.status} />
                <button className="text-xs text-slate-500 hover:text-white" onClick={() => setSelected(null)}>
                  Fechar ✕
                </button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs">
              <div>
                <p className="text-slate-500">ID</p>
                <p className="truncate font-mono text-slate-300">{selected.id}</p>
              </div>
              <div>
                <p className="text-slate-500">Provedor</p>
                <p className="text-slate-300">{selected.provider || '—'}</p>
              </div>
              <div>
                <p className="text-slate-500">Criada em</p>
                <p className="text-slate-300">{fmtDateTime(selected.created_at)}</p>
              </div>
              <div>
                <p className="text-slate-500">{selected.paid_at ? 'Paga em' : 'Expira em'}</p>
                <p className="text-slate-300">{fmtDateTime(selected.paid_at || selected.pix?.expires_at)}</p>
              </div>
            </div>

            {selected.status === 'pending' && (
              <div className="mt-5">
                {selected.pix?.qr_code_image && (
                  <div className="mx-auto mb-4 w-fit rounded-2xl bg-white p-3 shadow-glow">
                    <img src={selected.pix.qr_code_image} alt="QR Code Pix da cobrança" className="h-48 w-48" />
                  </div>
                )}
                {selected.pix?.copia_e_cola && (
                  <div>
                    <span className="label">Pix copia e cola</span>
                    <div className="flex gap-2">
                      <input className="input font-mono text-[11px]" readOnly value={selected.pix.copia_e_cola} />
                      <CopyButton text={selected.pix.copia_e_cola} />
                    </div>
                  </div>
                )}
                <div className="mt-4 flex items-center justify-between gap-2">
                  <p className="text-xs text-slate-400">
                    O status é atualizado automaticamente assim que o pagamento é confirmado.
                  </p>
                  <button className="btn-ghost shrink-0 px-3 py-1.5 text-xs" onClick={refreshSelected} disabled={refreshing}>
                    {refreshing ? <Spinner /> : '↻'} Atualizar
                  </button>
                </div>
              </div>
            )}

            {selected.status === 'paid' && (
              <div className="mt-5">
                <Alert tone="success">
                  Pagamento confirmado{selected.paid_at ? ` em ${fmtDateTime(selected.paid_at)}` : ''}. O valor líquido foi
                  creditado ao seu saldo disponível.
                </Alert>
              </div>
            )}

            {selected.status === 'expired' && (
              <div className="mt-5">
                <Alert tone="warning">Esta cobrança expirou sem confirmação de pagamento. Gere uma nova cobrança.</Alert>
              </div>
            )}

            {formError && (
              <div className="mt-4">
                <Alert tone="error">{formError}</Alert>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
