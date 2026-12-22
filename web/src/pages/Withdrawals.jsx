import React, { useCallback, useEffect, useState } from 'react';
import { api, brl, fmtDateTime, parseAmountToCents } from '../api.js';
import { Alert, Card, Empty, Field, SectionTitle, Spinner, StatusChip } from '../ui.jsx';

const KEY_TYPES = [
  { id: 'cpf', label: 'CPF' },
  { id: 'cnpj', label: 'CNPJ' },
  { id: 'email', label: 'E-mail' },
  { id: 'phone', label: 'Telefone' },
  { id: 'evp', label: 'Aleatória (EVP)' },
];

export default function Withdrawals() {
  const [availableCents, setAvailableCents] = useState(null);
  const [withdrawals, setWithdrawals] = useState([]);
  const [pixKeys, setPixKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [form, setForm] = useState({ amount: '', pix_key_id: '', holder_name: '', description: '' });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [formSuccess, setFormSuccess] = useState(null);

  const [keyForm, setKeyForm] = useState({ key: '', key_type: 'cpf', label: '', holder_name: '', holder_document: '' });
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState(null);
  const [showKeyForm, setShowKeyForm] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overview, w, k] = await Promise.all([
        api.get('/api/app/overview'),
        api.get('/api/app/withdrawals'),
        api.get('/api/app/pix-keys'),
      ]);
      setAvailableCents(overview.summary?.available_cents ?? 0);
      setWithdrawals(w.data || []);
      setPixKeys(k.data || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Atualiza saques em processamento periodicamente.
  useEffect(() => {
    const hasProcessing = withdrawals.some((w) => w.status === 'processing');
    if (!hasProcessing) return undefined;
    const timer = setInterval(async () => {
      try {
        const w = await api.get('/api/app/withdrawals');
        setWithdrawals(w.data || []);
      } catch {
        /* silencioso */
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [withdrawals]);

  async function refreshOne(id) {
    try {
      const res = await api.get(`/api/app/withdrawals/${id}`);
      setWithdrawals((list) => list.map((w) => (w.id === id ? res.data : w)));
    } catch (e) {
      setError(e.message);
    }
  }

  async function submitWithdrawal(e) {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);
    const cents = parseAmountToCents(form.amount);
    if (!Number.isFinite(cents) || cents < 100) {
      setFormError('Informe um valor válido a partir de R$ 1,00.');
      return;
    }
    if (availableCents !== null && cents > availableCents) {
      setFormError(`Saldo disponível insuficiente (disponível: ${brl(availableCents)}).`);
      return;
    }
    const chosen = pixKeys.find((k) => k.id === form.pix_key_id);
    if (!chosen) {
      setFormError('Cadastre e selecione uma chave Pix para receber o saque.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post('/api/app/withdrawals', {
        amount_cents: cents,
        pix_key: chosen.key,
        pix_key_type: chosen.key_type || 'evp',
        holder_name: form.holder_name || chosen.holder_name || undefined,
        description: form.description || undefined,
      });
      setFormSuccess(
        res.data.status === 'completed'
          ? 'Saque confirmado pelo provedor.'
          : 'Saque enviado ao provedor. O status será atualizado quando houver confirmação real da transferência.',
      );
      setForm({ amount: '', pix_key_id: form.pix_key_id, holder_name: form.holder_name, description: '' });
      await load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function addPixKey(e) {
    e.preventDefault();
    setKeyError(null);
    if (!keyForm.key || keyForm.key.trim().length < 3) {
      setKeyError('Informe uma chave Pix válida.');
      return;
    }
    setKeyBusy(true);
    try {
      await api.post('/api/app/pix-keys', {
        key: keyForm.key.trim(),
        key_type: keyForm.key_type,
        label: keyForm.label || undefined,
        holder_name: keyForm.holder_name || undefined,
        holder_document: keyForm.holder_document || undefined,
      });
      setKeyForm({ key: '', key_type: keyForm.key_type, label: '', holder_name: '', holder_document: '' });
      setShowKeyForm(false);
      const k = await api.get('/api/app/pix-keys');
      setPixKeys(k.data || []);
    } catch (err) {
      setKeyError(err.message);
    } finally {
      setKeyBusy(false);
    }
  }

  async function removeKey(id) {
    try {
      await api.del(`/api/app/pix-keys/${id}`);
      setPixKeys((list) => list.filter((k) => k.id !== id));
      if (form.pix_key_id === id) setForm((f) => ({ ...f, pix_key_id: '' }));
    } catch (err) {
      setKeyError(err.message);
    }
  }

  return (
    <div>
      <SectionTitle
        title="Saques"
        subtitle="Solicite transferências Pix reais. O saque só é marcado como concluído após confirmação do provedor financeiro."
        action={
          <button className="btn-ghost" onClick={load} disabled={loading}>
            {loading ? <Spinner /> : '↻'} Atualizar
          </button>
        }
      />

      {error && (
        <div className="mb-4">
          <Alert tone="error">{error}</Alert>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <div className="space-y-5 xl:col-span-2">
          <Card className="p-5">
            <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">Disponível para saque</p>
            <p className="mt-1 text-[30px] font-bold tracking-tight text-white">
              {availableCents === null ? '—' : brl(availableCents)}
            </p>
            <p className="mt-1 text-xs text-slate-400">Calculado a partir do registro contábil (ledger), nunca editável manualmente.</p>

            {formSuccess && (
              <div className="mt-4">
                <Alert tone="success">{formSuccess}</Alert>
              </div>
            )}
            {formError && (
              <div className="mt-4">
                <Alert tone="error">{formError}</Alert>
              </div>
            )}

            <form className="mt-4 space-y-3.5" onSubmit={submitWithdrawal}>
              <Field label="Valor do saque (R$)">
                <input
                  className="input"
                  inputMode="decimal"
                  placeholder="Ex.: 100,00"
                  value={form.amount}
                  onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                />
              </Field>
              <Field label="Chave Pix de destino" hint={pixKeys.length === 0 ? 'Cadastre uma chave Pix abaixo para sacar.' : undefined}>
                <select
                  className="input"
                  value={form.pix_key_id}
                  onChange={(e) => setForm((f) => ({ ...f, pix_key_id: e.target.value }))}
                >
                  <option value="">Selecione uma chave cadastrada…</option>
                  {pixKeys.map((k) => (
                    <option key={k.id} value={k.id}>
                      {(k.label ? `${k.label} · ` : '') + k.key}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Nome do titular (opcional)">
                <input
                  className="input"
                  placeholder="Titular da conta de destino"
                  value={form.holder_name}
                  onChange={(e) => setForm((f) => ({ ...f, holder_name: e.target.value }))}
                />
              </Field>
              <Field label="Descrição (opcional)">
                <input
                  className="input"
                  placeholder="Ex.: Retirada semanal"
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                />
              </Field>
              <button className="btn-primary w-full" type="submit" disabled={submitting}>
                {submitting && <Spinner />} Solicitar saque Pix
              </button>
            </form>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Chaves Pix cadastradas</h2>
              <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setShowKeyForm((v) => !v)}>
                {showKeyForm ? 'Cancelar' : '+ Nova chave'}
              </button>
            </div>

            {keyError && (
              <div className="mt-3">
                <Alert tone="error">{keyError}</Alert>
              </div>
            )}

            {showKeyForm && (
              <form className="mt-3 space-y-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5" onSubmit={addPixKey}>
                <Field label="Chave Pix">
                  <input
                    className="input"
                    placeholder="CPF, e-mail, telefone ou chave aleatória"
                    value={keyForm.key}
                    onChange={(e) => setKeyForm((f) => ({ ...f, key: e.target.value }))}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Tipo">
                    <select
                      className="input"
                      value={keyForm.key_type}
                      onChange={(e) => setKeyForm((f) => ({ ...f, key_type: e.target.value }))}
                    >
                      {KEY_TYPES.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Apelido (opcional)">
                    <input
                      className="input"
                      placeholder="Ex.: Minha conta"
                      value={keyForm.label}
                      onChange={(e) => setKeyForm((f) => ({ ...f, label: e.target.value }))}
                    />
                  </Field>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Titular (opcional)">
                    <input
                      className="input"
                      value={keyForm.holder_name}
                      onChange={(e) => setKeyForm((f) => ({ ...f, holder_name: e.target.value }))}
                    />
                  </Field>
                  <Field label="CPF/CNPJ (opcional)">
                    <input
                      className="input"
                      value={keyForm.holder_document}
                      onChange={(e) => setKeyForm((f) => ({ ...f, holder_document: e.target.value }))}
                    />
                  </Field>
                </div>
                <button className="btn-primary w-full py-2 text-xs" type="submit" disabled={keyBusy}>
                  {keyBusy && <Spinner />} Salvar chave Pix
                </button>
              </form>
            )}

            <div className="mt-3">
              {pixKeys.length === 0 ? (
                <Empty>Nenhuma chave Pix cadastrada.</Empty>
              ) : (
                <ul className="divide-y divide-white/[0.05]">
                  {pixKeys.map((k) => (
                    <li key={k.id} className="flex items-center gap-2 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm text-slate-100">{k.key}</p>
                        <p className="text-[11px] text-slate-500">
                          {k.label ? `${k.label} · ` : ''}
                          {k.key_type || 'evp'}
                          {k.holder_name ? ` · ${k.holder_name}` : ''}
                        </p>
                      </div>
                      <button className="btn-danger px-2.5 py-1" onClick={() => removeKey(k.id)}>
                        Remover
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        </div>

        <Card className="p-5 xl:col-span-3">
          <h2 className="text-sm font-semibold text-white">Histórico de saques</h2>
          <div className="mt-3">
            {loading && withdrawals.length === 0 ? (
              <div className="flex items-center gap-2 py-10 text-sm text-slate-400">
                <Spinner /> Carregando saques…
              </div>
            ) : withdrawals.length === 0 ? (
              <Empty>Nenhum saque solicitado ainda.</Empty>
            ) : (
              <div className="overflow-x-auto scroll-thin">
                <table className="w-full min-w-[600px] text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500">
                      <th className="pb-2 font-medium">Saque</th>
                      <th className="pb-2 font-medium">Valor</th>
                      <th className="pb-2 font-medium">Status</th>
                      <th className="pb-2 font-medium">Solicitado em</th>
                      <th className="pb-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {withdrawals.map((w) => (
                      <tr key={w.id}>
                        <td className="py-3 pr-3">
                          <p className="truncate text-slate-100">{w.pix_key}</p>
                          <p className="text-[11px] text-slate-500">
                            {w.description || w.holder_name || 'Saque Pix'}
                            {w.failure_reason ? ` · Motivo: ${w.failure_reason}` : ''}
                          </p>
                          {w.completed_at && (
                            <p className="text-[11px] text-emerald-400/80">Concluído em {fmtDateTime(w.completed_at)}</p>
                          )}
                        </td>
                        <td className="py-3 font-semibold text-white">{brl(w.amount_cents)}</td>
                        <td className="py-3">
                          <StatusChip status={w.status} />
                        </td>
                        <td className="py-3 text-xs text-slate-400">{fmtDateTime(w.created_at)}</td>
                        <td className="py-3 text-right">
                          {w.status === 'processing' && (
                            <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => refreshOne(w.id)}>
                              ↻ Consultar
                            </button>
                          )}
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
    </div>
  );
}
