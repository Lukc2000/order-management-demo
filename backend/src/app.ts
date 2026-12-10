import Fastify from 'fastify'
import { Pool } from 'pg'
import { createOrder, maxQuantity, OrderError } from './orders/create.js'
import type { OrderInput } from './orders/create.js'

export function buildApp(connectionString = process.env.DATABASE_URL) {
  const app = Fastify({
    logger: true,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  })
  const pool = new Pool({ connectionString })
  pool.on('error', (err) => app.log.error({ err }, 'Idle database connection failed.'))
  app.addHook('onClose', async () => pool.end())

  app.get('/health', async () => ({ status: 'ok' }))

  const positiveInteger = { type: 'integer', minimum: 1, maximum: maxQuantity }
  app.post<{ Body: OrderInput }>('/orders', {
    schema: {
      body: {
        type: 'object',
        required: ['customerEmail', 'items'],
        additionalProperties: false,
        properties: {
          customerEmail: { type: 'string', format: 'email' },
          couponCode: { type: 'string', minLength: 1 },
          items: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['productId', 'quantity'],
              additionalProperties: false,
              properties: { productId: positiveInteger, quantity: positiveInteger },
            },
          },
        },
      },
    },
  }, async (request, reply) => {
    try {
      return reply.code(201).send(await createOrder(pool, request.body))
    } catch (error) {
      if (!(error instanceof OrderError)) throw error
      return reply.code(error.statusCode).send({ message: error.message, ...error.details })
    }
  })

  return app
}
