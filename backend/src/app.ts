import Fastify from 'fastify'
import { Pool } from 'pg'
import { createOrder, maxQuantity, OrderError } from './orders/create.js'
import { listOrders, readCatalog, readOrder } from './orders/read.js'
import { attemptPayment } from './payments/attempt.js'
import { refundOrder } from './payments/refund.js'
import type { PaymentInput } from './payments/attempt.js'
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

  const customerQuery = {
    type: 'object',
    required: ['customerEmail'],
    properties: { customerEmail: { type: 'string', format: 'email' } },
  }
  type CustomerQuery = { customerEmail: string }

  app.get<{ Querystring: CustomerQuery }>('/products', {
    schema: { querystring: customerQuery },
  }, async ({ query }, reply) => {
    const catalog = await readCatalog(pool, query.customerEmail)
    return catalog ?? reply.code(404).send({ message: 'Customer not found.' })
  })

  app.get<{ Querystring: CustomerQuery }>('/orders', {
    schema: { querystring: customerQuery },
  }, async ({ query }, reply) => {
    const orders = await listOrders(pool, query.customerEmail)
    return orders ?? reply.code(404).send({ message: 'Customer not found.' })
  })

  const orderParams = {
    type: 'object',
    required: ['orderId'],
    properties: { orderId: { type: 'string', pattern: '^[1-9][0-9]{0,9}$' } },
  }
  type OrderParams = { orderId: string }

  app.get<{ Querystring: CustomerQuery; Params: OrderParams }>('/orders/:orderId', {
    schema: { querystring: customerQuery, params: orderParams },
  }, async ({ query, params }, reply) => {
    const order = Number(params.orderId) <= maxQuantity
      ? await readOrder(pool, query.customerEmail, params.orderId)
      : undefined
    return order ?? reply.code(404).send({ message: 'Order not found.' })
  })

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

  app.post<{ Querystring: CustomerQuery; Params: OrderParams; Body: PaymentInput }>('/orders/:orderId/payment-attempts', {
    schema: {
      querystring: customerQuery,
      params: orderParams,
      body: {
        type: 'object',
        required: ['idempotencyKey', 'outcome'],
        additionalProperties: false,
        properties: {
          idempotencyKey: { type: 'string', minLength: 1, maxLength: 255, pattern: '\\S' },
          outcome: { type: 'string', enum: ['succeeded', 'declined'] },
        },
      },
    },
  }, async ({ query, params, body }, reply) => {
    if (Number(params.orderId) > maxQuantity) return reply.code(404).send({ message: 'Order not found.' })
    try {
      return await attemptPayment(pool, query.customerEmail, params.orderId, body)
    } catch (error) {
      if (!(error instanceof OrderError)) throw error
      return reply.code(error.statusCode).send({ message: error.message })
    }
  })

  app.post<{ Querystring: CustomerQuery; Params: OrderParams }>('/orders/:orderId/refunds', {
    schema: {
      querystring: { ...customerQuery, additionalProperties: false },
      params: orderParams,
    },
  }, async ({ query, params, body }, reply) => {
    if (Number(params.orderId) > maxQuantity) return reply.code(404).send({ message: 'Order not found.' })
    if (body !== undefined) return reply.code(400).send({ message: 'Send the refund request without a body.' })
    try {
      return await refundOrder(pool, query.customerEmail, params.orderId)
    } catch (error) {
      if (!(error instanceof OrderError)) throw error
      return reply.code(error.statusCode).send({ message: error.message })
    }
  })

  return app
}
