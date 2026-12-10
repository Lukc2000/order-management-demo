import type { Pool } from 'pg'
import { enqueueOrderConfirmation } from '../notifications/confirmation.js'
import { OrderError } from '../orders/create.js'
import { readOrder } from '../orders/read.js'
import { simulatePayment } from './simulator.js'
import type { PaymentOutcome } from './simulator.js'

export type PaymentInput = { idempotencyKey: string; outcome: PaymentOutcome }

type Attempt = {
  id: number
  order_id: number
  idempotency_key: string
  requested_outcome: PaymentOutcome
  result: PaymentOutcome
  created_at: Date
  provider_reference: string | null
}

export async function attemptPayment(pool: Pool, customerEmail: string, orderId: string, input: PaymentInput) {
  const client = await pool.connect()
  let discardClient = false
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')

    const { rows: [order] } = await client.query<{
      customer_id: number; status: string; payment_status: string
    }>(`
      SELECT orders.customer_id, orders.status, orders.payment_status
      FROM orders JOIN customers ON customers.id = orders.customer_id
      WHERE customers.email = $1 AND orders.id = $2
      FOR UPDATE OF orders
    `, [customerEmail, orderId])
    if (!order) throw new OrderError(404, 'Order not found.')

    const { rows: [stored] } = await client.query<Attempt>(`
      SELECT * FROM payment_attempts WHERE order_id = $1 AND idempotency_key = $2
    `, [orderId, input.idempotencyKey])

    let attempt = stored
    if (stored) {
      if (stored.requested_outcome !== input.outcome) {
        throw new OrderError(409, 'This idempotency key was already used with a different outcome.')
      }
    } else {
      if (order.status !== 'pending_payment' || order.payment_status !== 'pending') {
        throw new OrderError(409, 'This order is no longer awaiting payment.')
      }
      const { rows: [{ expired }] } = await client.query<{ expired: boolean }>(
        'SELECT clock_timestamp() >= payment_deadline AS expired FROM orders WHERE id = $1',
        [orderId],
      )
      if (expired) throw new OrderError(409, 'The payment deadline has passed.')

      const payment = simulatePayment(input.outcome)
      const { rows } = await client.query<Attempt>(`
        INSERT INTO payment_attempts (order_id, idempotency_key, requested_outcome, result, provider_reference)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
      `, [orderId, input.idempotencyKey, input.outcome, payment.status,
        payment.status === 'succeeded' ? payment.reference : null])
      attempt = rows[0]

      if (payment.status === 'succeeded') {
        await client.query(`
          SELECT id FROM products
          WHERE id IN (SELECT product_id FROM order_items WHERE order_id = $1 AND reserved_quantity > 0)
          ORDER BY id FOR UPDATE
        `, [orderId])
        await client.query(`
          UPDATE products SET stock_quantity = stock_quantity - order_items.reserved_quantity
          FROM order_items
          WHERE order_items.order_id = $1 AND order_items.product_id = products.id AND reserved_quantity > 0
        `, [orderId])
        await client.query(`
          UPDATE order_items SET consumed_quantity = consumed_quantity + reserved_quantity, reserved_quantity = 0
          WHERE order_id = $1 AND reserved_quantity > 0
        `, [orderId])
        await client.query("UPDATE orders SET status = 'paid', payment_status = 'paid' WHERE id = $1", [orderId])
        await client.query(`
          UPDATE customers SET completed_orders_count = completed_orders_count + 1 WHERE id = $1
        `, [order.customer_id])
      }
    }

    const detail = await readOrder(client, customerEmail, orderId)
    if (!detail) throw new OrderError(404, 'Order not found.')
    if (!stored && attempt.result === 'succeeded') {
      await enqueueOrderConfirmation(client, customerEmail, detail)
    }
    await client.query('COMMIT')
    return { attempt, order: detail }
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      discardClient = true
    }
    throw error
  } finally {
    client.release(discardClient)
  }
}
