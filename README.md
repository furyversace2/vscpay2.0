# VSCPAY — Gateway de Pagamentos

Gateway de pagamentos privado (Pix) com painel web, API REST própria, webhooks assinados e arquitetura modular de provedor financeiro real (**Asaas**).

> A VSCPAY **não** custodia dinheiro. As cobranças Pix e as transferências são executadas pelo parceiro financeiro autorizado configurado. O saldo exibido na VSCPAY é um registro contábil interno (ledger) derivado dos eventos confirmados do provedor; saques só são marcados como concluídos após confirmação real do provedor (webhook `TRANSFER_DONE` ou consulta ativa).

## Stack

- **Backend:** Node.js 22+ (ESM), Express
- **Banco:** PostgreSQL (via `DATABASE_URL`) ou PGlite embutido (fallback quando `DATABASE_URL` não está definido — bom para desenvolvimento)
- **Frontend:** React 18 + Vite + Tailwind CSS (tema escuro preto/roxo/azul)
- **Autenticação do painel:** JWT em cookie httpOnly (usuário proprietário criado no bootstrap) + aceitação de JWT do Supabase Auth (HS256) quando `SUPABASE_URL`/`SUPABASE_JWT_SECRET` estão definidos
- **Documentação:** OpenAPI 3 em `/api/openapi.json` e Swagger UI em `/docs`

## Como rodar

```bash
npm install
npm run build        # compila o frontend para dist/
npm start            # inicia o servidor em 0.0.0.0:${PORT:-3000}
npm test             # testes do fluxo financeiro (PGlite em memória)
```

No primeiro acesso, `/api/auth/status` indica `needs_bootstrap: true` e a tela de login cria o **usuário proprietário**. Depois disso a VSCPAY é fechada: novos usuários só são criados se `ALLOW_REGISTRATION=true` (e `REGISTRATION_TOKEN` se definido).

## Variáveis de ambiente

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `PORT` | não (3000) | Porta HTTP |
| `APP_SECRET` | em produção | Segredo para assinar JWT de sessão |
| `APP_ENCRYPTION_KEY` | em produção | Chave para criptografar credenciais/segredos (AES-256-GCM) |
| `DATABASE_URL` | não | PostgreSQL gerenciado (ex.: Supabase connection string). Sem ela, usa PGlite em `.data/pglite` |
| `SUPABASE_DB_CA_CERT` | não | Certificado CA para TLS estrito do banco Supabase |
| `ASAAS_API_KEY` | para Pix/saques | API key do Asaas (provedor padrão) |
| `ASAAS_WEBHOOK_TOKEN` | para Pix/saques | Token esperado no header `asaas-access-token` dos webhooks recebidos |
| `ASAAS_ENV` | não | `sandbox` ou `production` |
| `ASAAS_BASE_URL` | não | Sobrescreve a base URL do Asaas (ex.: proxy interno) |
| `VSCPAY_PROVIDER` | não | Provedor ativo (padrão `asaas`) |
| `VSCPAY_DATA_DIR` | não | Diretório de dados local (`.data`) |
| `ALLOW_REGISTRATION` | não | Habilita cadastro além do proprietário |
| `REGISTRATION_TOKEN` | não | Token exigido para cadastro quando `ALLOW_REGISTRATION=true` |
| `PUBLIC_URL` | não | URL pública usada na documentação de integração |
| `WEBHOOK_WORKER_INTERVAL_MS` | não (15000) | Intervalo do worker de entrega/retry de webhooks |

As credenciais do provedor também podem ser salvas pelo painel (**Configurações → Provedor financeiro**), onde ficam criptografadas no banco. Variáveis de ambiente têm precedência.

## Provedor financeiro (Asaas)

Toda operação é uma requisição HTTP real à API v3 do Asaas (`https://api.asaas.com/v3` ou `https://api-sandbox.asaas.com/v3`):

- `POST /api/v1/payments` → `POST /customers` + `POST /payments` (billingType `PIX`) + `GET /payments/:id/pixQrCode`
- `GET /api/v1/payments/:id` → `GET /payments/:id` (sincroniza status real)
- `POST /api/v1/withdrawals` → `POST /transfers` (Pix) e reserva no ledger
- `GET /api/v1/balance` → saldo interno + `GET /finance/balance`
- Webhook recebido em `POST /webhooks/provider/asaas` (header `asaas-access-token`)

Eventos tratados: `PAYMENT_RECEIVED`, `PAYMENT_CONFIRMED`, `PAYMENT_OVERDUE`, `PAYMENT_EXPIRED`, `TRANSFER_DONE`, `TRANSFER_FAILED`, `TRANSFER_CANCELLED`.

Para adicionar outro provedor, implemente a interface em `server/providers/` (`createCustomer`, `createCharge`, `getCharge`, `getBalance`, `createTransfer`, `getTransfer`, `verifyAndParseWebhook`) e registre em `server/providers/index.js`.

## API REST (`/api/v1`)

Autenticação: `X-API-Key` + `X-API-Secret`, ou `Authorization: Bearer <key_id>:<api_secret>`. Chaves criadas com `require_signature: true` (padrão) exigem o header:

```
X-VSC-Signature: t=<unix_seconds>,v1=<hex hmac_sha256(api_secret, `${t}.${METHOD}.${path}.${rawBody}`)>
```

| Método | Rota | Descrição |
| --- | --- | --- |
| POST | `/api/v1/payments` | Cria cobrança Pix (`amount_cents` ou `amount`, `description`, `external_id`, `payer`, `expires_in_seconds`). Aceita `Idempotency-Key`. |
| GET | `/api/v1/payments/:id` | Consulta cobrança (sincroniza com o provedor) |
| GET | `/api/v1/balance` | Saldo disponível, pendente, recebido, sacado, nº de transações e saldo no provedor |
| POST | `/api/v1/withdrawals` | Solicita saque Pix real (`amount_cents`/`amount`, `pix_key`, `pix_key_type`, `holder_name`, `holder_document`). Aceita `Idempotency-Key`. |
| GET | `/api/v1/transactions` | Histórico de movimentações (filtros `type`, `status`, `limit`) |

Webhooks de saída: cadastrados no painel (**API & Webhooks**). Cada entrega envia `X-VSC-Event`, `X-VSC-Timestamp`, `X-VSC-Signature: t=<ts>,v1=<hmac_sha256(secret, `${ts}.${rawBody}`)>`. Assinatura verificável por `signWebhookPayload` em `server/services/webhooks.js`. Entregas falhas têm retry com backoff (`webhook_deliveries`).

## Segurança e consistência financeira

- Senhas com bcrypt; sessão em cookie httpOnly `vsc_session`.
- API Key/Secret: secret nunca é armazenado em texto puro (hash SHA-256 + versão cifrada AES-256-GCM para uso na assinatura); a secret só aparece uma vez na criação. Credenciais de provedor são cifradas no banco.
- Idempotência: `Idempotency-Key` nas rotas de API (replay retorna a mesma resposta com `Idempotent-Replayed: true`); `external_id` repetido devolve a cobrança pendente equivalente; webhooks recebidos são deduplicados por `(provider, event_id)`; transições de status são monotônicas (não retrocedem).
- Ledger em partidas dobradas (`ledger_entries`) com trava por usuário (`lockUserBalance`) — o saldo nunca é editável manualmente pelo usuário.
- Logs de auditoria em `audit_logs`.
- Endpoints de painel exigem sessão; configuração do provedor exige papel `owner`.

## Estrutura

```
server/
  app.js, index.js, config.js
  db/{index.js,schema.js}
  lib/{crypto.js,http.js,idempotency.js,openapi.js}
  middleware/auth.js
  providers/{asaas.js,index.js}
  routes/{auth.js,app.js,apiV1.js,webhooksInbound.js,docs.js}
  services/{ledger.js,payments.js,withdrawals.js,webhooks.js,settings.js,audit.js}
web/src/{main.jsx,App.jsx,api.js,ui.jsx,pages/*}
test/vscpay.test.js
```

## Integração com plataformas de bots (ex.: Onionbot)

1. No painel, crie uma API Key (guarde key e secret) e cadastre um webhook para `payment.paid`.
2. A plataforma chama `POST https://<seu-domínio>/api/v1/payments` com o valor e `external_id` do pedido.
3. Exiba `pix.copia_e_cola` / `pix.qr_code_image` ao cliente.
4. Quando o pagamento for confirmado no Asaas, a VSCPAY credita o ledger e entrega o webhook `payment.paid` assinado com o `payment.id` e `external_id`.
5. A plataforma libera o acesso e pode consultar `GET /api/v1/payments/:id` a qualquer momento.
