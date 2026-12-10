import type { Pool } from 'pg'
import { OrderError } from '../orders/create.js'
import type { Currency } from '../orders/pricing.js'
import { simulateFullRefund } from './simulator.js'

export type Refund = {
  order_id: number
  payment_attempt_id: number
  amount_minor: number
  currency: Currency
  provider_reference: string
  created_at: string
}

export function serializeRefund(refund: Refund): Refund {
  return { ...refund, created_at: new Date(refund.created_at).toISOString() }
}

export async function refundOrder(pool: Pool, customerEmail: string, orderId: string) {
  const client = await pool.connect()
  let discardClient = false
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')

    const { rows: [order] } = await client.query<{
      status: string; payment_status: string; total_minor: string; currency: Currency
    }>(`
      SELECT orders.status, orders.payment_status, orders.total_minor, orders.currency
      FROM orders JOIN customers ON customers.id = orders.customer_id
      WHERE customers.email = $1 AND orders.id = $2
      FOR UPDATE OF orders
    `, [customerEmail, orderId])
    if (!order) throw new OrderError(404, 'Order not found.')

    const { rows: [stored] } = await client.query<{ refund: Refund }>(
      'SELECT to_jsonb(refunds) AS refund FROM refunds WHERE order_id = $1',
      [orderId],
    )
    if (stored) {
      await client.query('COMMIT')
      return serializeRefund(stored.refund)
    }

    if (order.status !== 'paid' || order.payment_status !== 'paid') {
      throw new OrderError(409, 'Only successfully paid orders can be refunded.')
    }

    const { rows: [payment] } = await client.query<{ id: number; provider_reference: string }>(`
      SELECT id, provider_reference FROM payment_attempts
      WHERE order_id = $1 AND result = 'succeeded' AND provider_reference IS NOT NULL
      ORDER BY id LIMIT 1
    `, [orderId])
    if (!payment) throw new OrderError(409, 'This order has no successful payment to refund.')

    const simulation = simulateFullRefund(payment.provider_reference)
    const { rows: [{ refund }] } = await client.query<{ refund: Refund }>(`
      INSERT INTO refunds (order_id, payment_attempt_id, amount_minor, currency, provider_reference)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING to_jsonb(refunds) AS refund
    `, [orderId, payment.id, order.total_minor, order.currency, simulation.reference])

    await client.query(
      'UPDATE orders SET status = $2, payment_status = $2 WHERE id = $1',
      [orderId, simulation.status],
    )
    await client.query('COMMIT')
    return serializeRefund(refund)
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
