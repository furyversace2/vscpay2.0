import React, { useCallback, useEffect, useState } from 'react';
import { api, fmtDateTime } from '../api.js';
import { Alert, Card, Empty, Field, SectionTitle, Spinner, StatusChip } from '../ui.jsx';

function CopyRow({ label, value }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div>
      <span className="label">{label}</span>
      <div className="flex items-center gap-2">
        <code className="flex-1 truncate rounded-xl border border-white/10 bg-ink-950/70 px-3 py-2 text-xs text-slate-200">{value}</code>
        <button className="btn-ghost shrink-0 px-3 py-2 text-xs" onClick={copy}>
          {copied ? '✓ Copiado' : 'Copiar'}
        </button>
      </div>
    </div>
  );
}

const EVENT_LABELS = {
  'payment.paid': 'Pagamento confirmado',
  'payment.expired': 'Pagamento expirado',
  'withdrawal.completed': 'Saque concluído',
  'withdrawal.failed': 'Saque falhou',
};

export default function Integrations() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [keyForm, setKeyForm] = useState({ name: '', require_signature: true });
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState(null);
  const [newSecret, setNewSecret] = useState(null);

  const [hookForm, setHookForm] = useState({ url: '', events: ['payment.paid', 'withdrawal.completed'] });
  const [hookBusy, setHookBusy] = useState(false);
  const [hookError, setHookError] = useState(null);
  const [newHookSecret, setNewHookSecret] = useState(null);

  const [events, setEvents] = useState([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overview, hooks] = await Promise.all([api.get('/api/app/overview'), api.get('/api/app/webhooks')]);
      setData({ ...overview, webhooks: hooks.data, webhook_events: hooks.events });
      setEvents(hooks.events || ['payment.paid', 'payment.expired', 'withdrawal.completed', 'withdrawal.failed']);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function createKey(e) {
    e.preventDefault();
    setKeyError(null);
    setNewSecret(null);
    if (!keyForm.name || keyForm.name.trim().length < 2) {
      setKeyError('Informe um nome para a API Key.');
      return;
    }
    setKeyBusy(true);
    try {
      const res = await api.post('/api/app/api-keys', {
        name: keyForm.name.trim(),
        require_signature: keyForm.require_signature,
      });
      setNewSecret(res.data);
      setKeyForm({ name: '', require_signature: true });
      await load();
    } catch (err) {
      setKeyError(err.message);
    } finally {
      setKeyBusy(false);
    }
  }

  async function revokeKey(id) {
    try {
      await api.post(`/api/app/api-keys/${id}/revoke`);
      await load();
    } catch (err) {
      setKeyError(err.message);
    }
  }

  async function createHook(e) {
    e.preventDefault();
    setHookError(null);
    setNewHookSecret(null);
    if (hookForm.events.length === 0) {
      setHookError('Selecione ao menos um evento.');
      return;
    }
    setHookBusy(true);
    try {
      const res = await api.post('/api/app/webhooks', { url: hookForm.url.trim(), events: hookForm.events });
      setNewHookSecret(res.data);
      setHookForm({ url: '', events: hookForm.events });
      await load();
    } catch (err) {
      setHookError(err.message);
    } finally {
      setHookBusy(false);
    }
  }

  async function removeHook(id) {
    try {
      await api.del(`/api/app/webhooks/${id}`);
      await load();
    } catch (err) {
      setHookError(err.message);
    }
  }

  function toggleEvent(ev) {
    setHookForm((f) => ({
      ...f,
      events: f.events.includes(ev) ? f.events.filter((x) => x !== ev) : [...f.events, ev],
    }));
  }

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 py-16 text-sm text-slate-400">
        <Spinner /> Carregando integrações…
      </div>
    );
  }
  if (error && !data) return <Alert tone="error">{error}</Alert>;
  if (!data) return null;

  const integration = data.integration || {};
  const apiKeys = data.api_keys || [];
  const webhooks = data.webhooks?.endpoints || [];
  const deliveries = data.webhooks?.deliveries || [];

  const curlPayment = `curl -X POST ${integration.api_base_url}/payments \\
  -H "Authorization: Bearer vsc_sk_SUA_SECRET" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: pedido-1234" \\
  -d '{"amount": 49.90, "description": "Pedido #1234", "external_id": "pedido-1234"}'`;

  const curlBalance = `curl ${integration.api_base_url}/balance \\
  -H "Authorization: Bearer vsc_sk_SUA_SECRET"`;

  return (
    <div>
      <SectionTitle
        title="Integrações & API"
        subtitle="Conecte plataformas externas (bots, painéis de vendas) à VSCPAY com API Keys, assinatura de requisições e webhooks assinados."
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
          <h2 className="text-sm font-semibold text-white">Endpoints de integração</h2>
          <div className="mt-3 space-y-3">
            <CopyRow label="URL base da API" value={integration.api_base_url || ''} />
            <CopyRow label="URL de webhook do provedor (entrada)" value={integration.provider_webhook_url || ''} />
            <CopyRow label="Documentação (Swagger UI)" value={integration.docs_url || ''} />
            <CopyRow label="OpenAPI JSON" value={integration.openapi_url || ''} />
          </div>
          <div className="mt-4 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs text-slate-400">
            Autenticação: envie <code className="text-violet-300">Authorization: Bearer &lt;api_secret&gt;</code>. Quando a
            chave exige assinatura, inclua{' '}
            <code className="text-violet-300">X-VSC-Key: &lt;key_id&gt;</code>,{' '}
            <code className="text-violet-300">X-VSC-Timestamp</code> e{' '}
            <code className="text-violet-300">X-VSC-Signature</code> (HMAC-SHA256 de{' '}
            <code>timestamp.método.caminho.corpo</code> com a API Secret). Detalhes e exemplos completos em{' '}
            <a className="text-violet-300 underline" href="/docs" target="_blank" rel="noreferrer">
              /docs
            </a>
            .
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-white">Exemplos de requisição</h2>
          <div className="mt-3 space-y-3">
            <div>
              <span className="label">Criar cobrança Pix</span>
              <pre className="overflow-x-auto scroll-thin rounded-xl border border-white/10 bg-ink-950/80 p-3 text-[11px] leading-relaxed text-slate-200">
                {curlPayment}
              </pre>
            </div>
            <div>
              <span className="label">Consultar saldo</span>
              <pre className="overflow-x-auto scroll-thin rounded-xl border border-white/10 bg-ink-950/80 p-3 text-[11px] leading-relaxed text-slate-200">
                {curlBalance}
              </pre>
            </div>
            <p className="text-[11px] text-slate-500">
              Endpoints disponíveis: POST /payments · GET /payments/:id · GET /balance · POST /withdrawals · GET /transactions
            </p>
          </div>
        </Card>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card className="p-5">
          <h2 className="text-sm font-semibold text-white">API Keys</h2>
          <p className="mt-1 text-xs text-slate-400">
            A API Secret é exibida apenas uma vez, na criação. Ela é armazenada criptografada e usada para assinar requisições.
          </p>

          {newSecret && (
            <div className="mt-3">
              <Alert tone="success">
                <p className="font-semibold">Chave criada — guarde agora a API Secret:</p>
                <p className="mt-1 font-mono text-xs break-all">key_id: {newSecret.key_id}</p>
                <p className="font-mono text-xs break-all">api_secret: {newSecret.api_secret}</p>
                <p className="mt-1 text-[11px]">{newSecret.warning}</p>
              </Alert>
            </div>
          )}
          {keyError && (
            <div className="mt-3">
              <Alert tone="error">{keyError}</Alert>
            </div>
          )}

          <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={createKey}>
            <div className="min-w-[180px] flex-1">
              <Field label="Nome da chave">
                <input
                  className="input"
                  placeholder="Ex.: Onionbot produção"
                  value={keyForm.name}
                  onChange={(e) => setKeyForm((f) => ({ ...f, name: e.target.value }))}
                />
              </Field>
            </div>
            <label className="flex items-center gap-2 pb-2.5 text-xs text-slate-300">
              <input
                type="checkbox"
                className="h-4 w-4 accent-violet-500"
                checked={keyForm.require_signature}
                onChange={(e) => setKeyForm((f) => ({ ...f, require_signature: e.target.checked }))}
              />
              Exigir assinatura
            </label>
            <button className="btn-primary px-4 py-2.5 text-xs" type="submit" disabled={keyBusy}>
              {keyBusy && <Spinner />} Criar API Key
            </button>
          </form>

          <div className="mt-4">
            {apiKeys.length === 0 ? (
              <Empty>Nenhuma API Key criada.</Empty>
            ) : (
              <ul className="divide-y divide-white/[0.05]">
                {apiKeys.map((k) => (
                  <li key={k.id} className="flex items-center gap-2 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-slate-100">
                        {k.name}{' '}
                        <span className="font-mono text-[11px] text-slate-500">{k.key_id}</span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {k.require_signature ? 'Assinatura obrigatória' : 'Somente Bearer'} · criada {fmtDateTime(k.created_at)}
                        {k.last_used_at ? ` · último uso ${fmtDateTime(k.last_used_at)}` : ''}
                      </p>
                    </div>
                    {k.revoked_at ? (
                      <span className="chip bg-slate-500/15 text-slate-400">Revogada</span>
                    ) : (
                      <button className="btn-danger px-2.5 py-1" onClick={() => revokeKey(k.id)}>
                        Revogar
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-white">Webhooks de saída</h2>
          <p className="mt-1 text-xs text-slate-400">
            Notificamos sua plataforma com payload assinado (HMAC-SHA256 no header{' '}
            <code className="text-violet-300">X-VSC-Signature</code>) e reenvio automático em caso de falha.
          </p>

          {newHookSecret && (
            <div className="mt-3">
              <Alert tone="success">
                <p className="font-semibold">Webhook criado — guarde o secret para validar assinaturas:</p>
                <p className="font-mono text-xs break-all">{newHookSecret.url}</p>
                <p className="font-mono text-xs break-all">secret: {newHookSecret.secret}</p>
              </Alert>
            </div>
          )}
          {hookError && (
            <div className="mt-3">
              <Alert tone="error">{hookError}</Alert>
            </div>
          )}

          <form className="mt-4 space-y-3" onSubmit={createHook}>
            <Field label="URL de destino (https)">
              <input
                className="input"
                placeholder="https://suaplataforma.com/webhooks/vscpay"
                value={hookForm.url}
                onChange={(e) => setHookForm((f) => ({ ...f, url: e.target.value }))}
              />
            </Field>
            <div>
              <span className="label">Eventos</span>
              <div className="flex flex-wrap gap-2">
                {events.map((ev) => (
                  <label
                    key={ev}
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-1.5 text-xs transition ${
                      hookForm.events.includes(ev)
                        ? 'border-violet-500/50 bg-violet-500/15 text-violet-200'
                        : 'border-white/10 bg-white/[0.02] text-slate-400'
                    }`}
                  >
                    <input type="checkbox" className="hidden" checked={hookForm.events.includes(ev)} onChange={() => toggleEvent(ev)} />
                    {EVENT_LABELS[ev] || ev} <span className="font-mono opacity-60">({ev})</span>
                  </label>
                ))}
              </div>
            </div>
            <button className="btn-primary w-full py-2.5 text-xs" type="submit" disabled={hookBusy}>
              {hookBusy && <Spinner />} Adicionar webhook
            </button>
          </form>

          <div className="mt-4">
            {webhooks.length === 0 ? (
              <Empty>Nenhum endpoint de webhook cadastrado.</Empty>
            ) : (
              <ul className="divide-y divide-white/[0.05]">
                {webhooks.map((h) => (
                  <li key={h.id} className="flex items-center gap-2 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs text-slate-100">{h.url}</p>
                      <p className="text-[11px] text-slate-500">{(h.events || []).join(' · ')}</p>
                    </div>
                    <button className="btn-danger px-2.5 py-1" onClick={() => removeHook(h.id)}>
                      Remover
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {deliveries.length > 0 && (
            <div className="mt-5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Últimas entregas</h3>
              <div className="mt-2 max-h-64 overflow-y-auto scroll-thin">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wider text-slate-500">
                      <th className="pb-1.5 font-medium">Evento</th>
                      <th className="pb-1.5 font-medium">Status</th>
                      <th className="pb-1.5 font-medium">Tentativas</th>
                      <th className="pb-1.5 font-medium">HTTP</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {deliveries.slice(0, 20).map((d) => (
                      <tr key={d.id}>
                        <td className="py-1.5 font-mono text-[11px] text-slate-300">{d.event}</td>
                        <td className="py-1.5">
                          <StatusChip status={d.status === 'delivered' ? 'completed' : d.status === 'failed' ? 'failed' : 'pending'} />
                        </td>
                        <td className="py-1.5 text-slate-400">{d.attempts}</td>
                        <td className="py-1.5 text-slate-400">{d.last_status ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
