export function buildOpenApi(baseUrl) {
  return {
    openapi: '3.0.3',
    info: {
      title: 'VSCPAY — Gateway API',
      version: '1.0.0',
      description: [
        'API REST da gateway privada VSCPAY para integração com plataformas externas e bots.',
        '',
        '**Autenticação (machine-to-machine)**',
        '- Modo seguro (padrão): enviar `X-API-Key` e assinatura `X-VSC-Signature: t=<unix>,v1=<hmac>`',
        '- Modo simples (`require_signature=false`): `X-API-Key` + `X-API-Secret`, ou `Authorization: Bearer <key_id>:<api_secret>`',
        '',
        'Assinatura: `v1 = HMAC_SHA256(api_secret, "<t>.<METHOD>.<path>.<rawBody>")` em hex.',
        '',
        '**Idempotência**: `POST /payments` e `POST /withdrawals` aceitam `Idempotency-Key`.',
        'Replays com o mesmo corpo devolvem a resposta original e o header `Idempotent-Replayed: true`.',
        '',
        '**Webhooks de saída** (VSCPAY → sua plataforma): assinatura `X-VSC-Signature: t=<unix>,v1=<hmac>` com',
        '`v1 = HMAC_SHA256(webhook_secret, "<t>.<rawBody>")`. Eventos: `payment.paid`, `payment.expired`,',
        '`withdrawal.completed`, `withdrawal.failed`. Responda 2xx; retries com backoff até 6 tentativas.',
      ].join('\n'),
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
    components: {
      securitySchemes: {
        ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
        ApiSecret: { type: 'apiKey', in: 'header', name: 'X-API-Secret' },
        Signature: { type: 'apiKey', in: 'header', name: 'X-VSC-Signature', description: 't=<unix>,v1=<hmac_sha256>' },
        IdempotencyKey: { type: 'apiKey', in: 'header', name: 'Idempotency-Key' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                details: { nullable: true },
              },
            },
          },
        },
        Payment: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            external_id: { type: 'string', nullable: true },
            description: { type: 'string', nullable: true },
            amount_cents: { type: 'integer' },
            status: { type: 'string', enum: ['pending', 'paid', 'expired', 'failed', 'cancelled'] },
            provider: { type: 'string' },
            provider_payment_id: { type: 'string', nullable: true },
            pix_code: { type: 'string', nullable: true, description: 'Pix copia-e-cola' },
            qr_image: { type: 'string', nullable: true, description: 'Imagem do QR Code (data URL)' },
            expires_at: { type: 'string', format: 'date-time', nullable: true },
            paid_at: { type: 'string', format: 'date-time', nullable: true },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        Withdrawal: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            amount_cents: { type: 'integer' },
            status: { type: 'string', enum: ['processing', 'completed', 'failed'] },
            pix_key: { type: 'string' },
            pix_key_type: { type: 'string', nullable: true },
            provider_transfer_id: { type: 'string', nullable: true },
            failure_reason: { type: 'string', nullable: true },
            created_at: { type: 'string', format: 'date-time' },
            completed_at: { type: 'string', format: 'date-time', nullable: true },
          },
        },
        Transaction: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            type: { type: 'string', enum: ['payment', 'withdrawal'] },
            direction: { type: 'string', enum: ['in', 'out'] },
            amount_cents: { type: 'integer' },
            status: { type: 'string' },
            description: { type: 'string', nullable: true },
            payment_id: { type: 'string', nullable: true },
            withdrawal_id: { type: 'string', nullable: true },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    security: [{ ApiKey: [] }, { ApiSecret: [] }, { Signature: [] }],
    paths: {
      '/payments': {
        post: {
          summary: 'Criar cobrança Pix',
          description: 'Cria uma cobrança Pix real no provedor financeiro configurado e retorna QR Code + copia-e-cola.',
          parameters: [{ $ref: 'components#/parameters/IdempotencyKeyHeader' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['amount'],
                  properties: {
                    amount: { type: 'number', example: 49.9, description: 'Valor em reais (mínimo 1.00)' },
                    amount_cents: { type: 'integer', example: 4990, description: 'Alternativa em centavos' },
                    description: { type: 'string', example: 'Pedido #1042' },
                    external_id: { type: 'string', example: 'order_1042', description: 'Identificador da sua plataforma (idempotente)' },
                    expires_in_seconds: { type: 'integer', example: 3600 },
                    payer: {
                      type: 'object',
                      properties: {
                        name: { type: 'string', example: 'João Silva' },
                        cpf_cnpj: { type: 'string', example: '12345678901' },
                        email: { type: 'string', example: 'joao@exemplo.com' },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            201: {
              description: 'Cobrança criada',
              content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Payment' } } } } },
            },
            400: { description: 'Valor inválido' },
            503: { description: 'Provedor financeiro não configurado' },
          },
        },
        get: {
          summary: 'Listar cobranças',
          parameters: [
            { in: 'query', name: 'status', schema: { type: 'string' } },
            { in: 'query', name: 'limit', schema: { type: 'integer', default: 50 } },
          ],
          responses: { 200: { description: 'Lista de cobranças' } },
        },
      },
      '/payments/{id}': {
        get: {
          summary: 'Consultar cobrança',
          description: 'Consulta o estado real da cobrança no provedor quando ainda pendente.',
          parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
          responses: {
            200: { description: 'Cobrança', content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Payment' } } } } } },
            404: { description: 'Não encontrada' },
          },
        },
      },
      '/balance': {
        get: {
          summary: 'Consultar saldo',
          responses: {
            200: {
              description: 'Saldo do ledger (centavos)',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      data: {
                        type: 'object',
                        properties: {
                          currency: { type: 'string', example: 'BRL' },
                          available_cents: { type: 'integer' },
                          pending_cents: { type: 'integer' },
                          pending_withdrawals_cents: { type: 'integer' },
                          total_received_cents: { type: 'integer' },
                          total_withdrawn_cents: { type: 'integer' },
                          transactions_count: { type: 'integer' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/withdrawals': {
        post: {
          summary: 'Solicitar saque Pix',
          description:
            'Reserva o valor no ledger e envia a transferência Pix real ao provedor. O status só passa a "completed" após confirmação do provedor (via resposta ou webhook).',
          parameters: [{ $ref: 'components#/parameters/IdempotencyKeyHeader' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['amount', 'pix_key'],
                  properties: {
                    amount: { type: 'number', example: 100.0 },
                    amount_cents: { type: 'integer', example: 10000 },
                    pix_key: { type: 'string', example: 'joao@exemplo.com' },
                    pix_key_type: { type: 'string', enum: ['cpf', 'cnpj', 'email', 'phone', 'evp'], example: 'email' },
                    holder_name: { type: 'string', example: 'João Silva' },
                    holder_document: { type: 'string', example: '12345678901' },
                    description: { type: 'string', example: 'Saque semanal' },
                  },
                },
              },
            },
          },
          responses: {
            201: { description: 'Saque solicitado', content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Withdrawal' } } } } } },
            400: { description: 'Saldo insuficiente ou dados inválidos' },
            503: { description: 'Provedor não configurado' },
          },
        },
        get: { summary: 'Listar saques', responses: { 200: { description: 'Lista de saques' } } },
      },
      '/withdrawals/{id}': {
        get: {
          summary: 'Consultar saque',
          parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'Saque' }, 404: { description: 'Não encontrado' } },
        },
      },
      '/transactions': {
        get: {
          summary: 'Listar transações',
          parameters: [
            { in: 'query', name: 'type', schema: { type: 'string', enum: ['payment', 'withdrawal'] } },
            { in: 'query', name: 'status', schema: { type: 'string' } },
            { in: 'query', name: 'limit', schema: { type: 'integer', default: 50 } },
          ],
          responses: {
            200: { description: 'Transações', content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Transaction' } } } } } } },
          },
        },
      },
    },
    'x-webhooks': {
      'payment.paid': {
        summary: 'Cobrança confirmada',
        description:
          'Enviado quando o provedor confirma o pagamento. Verifique X-VSC-Timestamp e X-VSC-Signature com o secret do endpoint:\n' +
          '`v1 = HMAC_SHA256(secret, "<timestamp>.<rawBody>")`. Recuse timestamps com mais de 5 minutos e deliveries repetidas pelo header X-VSC-Delivery.',
        headers: {
          'X-VSC-Signature': { schema: { type: 'string', example: 't=1710000000,v1=abc123...' } },
          'X-VSC-Event': { schema: { type: 'string', example: 'payment.paid' } },
          'X-VSC-Delivery': { schema: { type: 'string' } },
        },
        payload: {
          event: 'payment.paid',
          reference: 'payment:<id>',
          created_at: '2026-01-01T12:00:00.000Z',
          data: { payment_id: 'pay_...', external_id: 'order_1042', status: 'paid', amount_cents: 4990, paid_at: '2026-01-01T12:00:00.000Z', description: 'Pedido #1042' },
        },
      },
      'payment.expired': {
        summary: 'Cobrança expirada',
        payload: { event: 'payment.expired', data: { payment_id: 'pay_...', external_id: 'order_1042', status: 'expired', amount_cents: 4990 } },
      },
      'withdrawal.completed': {
        summary: 'Saque confirmado pelo provedor',
        payload: { event: 'withdrawal.completed', data: { withdrawal_id: 'wdr_...', status: 'completed', amount_cents: 10000 } },
      },
      'withdrawal.failed': {
        summary: 'Saque rejeitado/estornado',
        payload: { event: 'withdrawal.failed', data: { withdrawal_id: 'wdr_...', status: 'failed', amount_cents: 10000, failure_reason: 'Chave Pix inválida' } },
      },
    },
  };
}
