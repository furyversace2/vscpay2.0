import React, { useCallback, useEffect, useState } from 'react';
import { api, fmtDateTime } from '../api.js';
import { Alert, Card, Empty, Field, SectionTitle, Spinner, StatusChip } from '../ui.jsx';

export default function Settings() {
  const [status, setStatus] = useState(null);
  const [audit, setAudit] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [form, setForm] = useState({ api_key: '', webhook_token: '', environment: 'sandbox', base_url: '' });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [saveOk, setSaveOk] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, logs] = await Promise.all([api.get('/api/app/settings/provider'), api.get('/api/app/audit-logs?limit=40')]);
      const s = st.data;
      setStatus(s);
      setForm((f) => ({
        ...f,
        environment: s.environment || 'sandbox',
        base_url: s.base_url || '',
      }));
      setAudit(logs.data || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function save(e) {
    e.preventDefault();
    setSaveError(null);
    setSaveOk(null);
    setSaving(true);
    try {
      const payload = {
        provider: status?.provider || 'asaas',
        asaas: {
          environment: form.environment,
          base_url: form.base_url || undefined,
          api_key: form.api_key || undefined,
          webhook_token: form.webhook_token || undefined,
        },
      };
      const res = await api.put('/api/app/settings/provider', payload);
      setStatus(res.data);
      setForm((f) => ({ ...f, api_key: '', webhook_token: '' }));
      setSaveOk('Configurações salvas. As credenciais foram armazenadas criptografadas e não são exibidas novamente.');
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 py-16 text-sm text-slate-400">
        <Spinner /> Carregando configurações…
      </div>
    );
  }
  if (error && !status) return <Alert tone="error">{error}</Alert>;
  if (!status) return null;

  return (
    <div>
      <SectionTitle
        title="Configurações"
        subtitle="Configure o provedor financeiro real (Asaas) que processa cobranças Pix, saldos e transferências da VSCPAY."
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

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Provedor financeiro · Asaas</h2>
            <span className={`chip ${status.configured ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
              {status.configured ? 'Configurado' : 'Não configurado'}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs">
            <div>
              <p className="text-slate-500">API Key</p>
              <p className="text-slate-200">
                {status.has_api_key ? 'Presente' : 'Ausente'}{' '}
                <span className="text-slate-500">({status.source?.api_key || 'missing'})</span>
              </p>
            </div>
            <div>
              <p className="text-slate-500">Webhook Token</p>
              <p className="text-slate-200">
                {status.has_webhook_token ? 'Presente' : 'Ausente'}{' '}
                <span className="text-slate-500">({status.source?.webhook_token || 'missing'})</span>
              </p>
            </div>
            <div>
              <p className="text-slate-500">Ambiente</p>
              <p className="text-slate-200">{status.environment}</p>
            </div>
            <div>
              <p className="text-slate-500">Webhook de entrada</p>
              <p className="font-mono text-[11px] text-slate-300">{status.webhook_path}</p>
            </div>
          </div>

          <div className="mt-3">
            <Alert tone="info">{status.notes}</Alert>
          </div>

          {saveOk && (
            <div className="mt-3">
              <Alert tone="success">{saveOk}</Alert>
            </div>
          )}
          {saveError && (
            <div className="mt-3">
              <Alert tone="error">{saveError}</Alert>
            </div>
          )}

          <form className="mt-4 space-y-3.5" onSubmit={save}>
            <Field
              label="API Key do provedor (Asaas)"
              hint={status.has_api_key ? 'Deixe em branco para manter a chave atual.' : 'Encontrada em Asaas → Integrações → API.'}
            >
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                placeholder={status.has_api_key ? '•••••••• (mantida)' : 'Informe a API Key'}
                value={form.api_key}
                onChange={(e) => setForm((f) => ({ ...f, api_key: e.target.value }))}
              />
            </Field>
            <Field
              label="Webhook Token"
              hint="Token configurado no painel do provedor para validar webhooks recebidos."
            >
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                placeholder={status.has_webhook_token ? '•••••••• (mantido)' : 'Informe o token do webhook'}
                value={form.webhook_token}
                onChange={(e) => setForm((f) => ({ ...f, webhook_token: e.target.value }))}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Ambiente">
                <select
                  className="input"
                  value={form.environment}
                  onChange={(e) => setForm((f) => ({ ...f, environment: e.target.value }))}
                >
                  <option value="sandbox">Sandbox (testes)</option>
                  <option value="production">Produção</option>
                </select>
              </Field>
              <Field label="Base URL (opcional)">
                <input
                  className="input"
                  placeholder="Padrão do provedor"
                  value={form.base_url}
                  onChange={(e) => setForm((f) => ({ ...f, base_url: e.target.value }))}
                />
              </Field>
            </div>
            <button className="btn-primary w-full" type="submit" disabled={saving}>
              {saving && <Spinner />} Salvar configuração
            </button>
            <p className="text-[11px] text-slate-500">
              Variáveis de ambiente <code>ASAAS_API_KEY</code> e <code>ASAAS_WEBHOOK_TOKEN</code>, quando definidas na
              hospedagem, têm precedência sobre os valores do banco. Configure o webhook no Asaas apontando para{' '}
              <code className="text-violet-300">/webhooks/provider/asaas</code> com o mesmo token.
            </p>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-white">Logs de auditoria</h2>
          <p className="mt-1 text-xs text-slate-400">Registro imutável de ações sensíveis (criações, saques, chaves, configurações).</p>
          <div className="mt-3 max-h-[520px] overflow-y-auto scroll-thin">
            {audit.length === 0 ? (
              <Empty>Nenhum registro de auditoria ainda.</Empty>
            ) : (
              <ul className="divide-y divide-white/[0.05]">
                {audit.map((a) => (
                  <li key={a.id} className="py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium text-slate-100">{a.action}</p>
                      <span className="text-[11px] text-slate-500">{fmtDateTime(a.created_at)}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {a.entity || '—'}
                      {a.entity_id ? ` · ${String(a.entity_id).slice(0, 18)}` : ''}
                      {a.actor ? ` · por ${a.actor}` : ''}
                      {a.ip ? ` · ${a.ip}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
