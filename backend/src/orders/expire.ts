import type { Pool } from 'pg'

async function expireNextOrder(pool: Pool): Promise<boolean> {
  const client = await pool.connect()
  let discardClient = false
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')

    const { rows: [candidate] } = await client.query<{ id: number }>(`
      SELECT id FROM orders
      WHERE status = 'pending_payment' AND payment_status = 'pending'
        AND payment_deadline <= statement_timestamp()
      ORDER BY payment_deadline, id
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `)
    if (!candidate) {
      await client.query('COMMIT')
      return false
    }

    const { rows: [expired] } = await client.query<{ customer_id: number }>(`
      UPDATE orders SET status = 'expired', payment_status = 'expired'
      WHERE id = $1 AND status = 'pending_payment' AND payment_status = 'pending'
        AND payment_deadline <= clock_timestamp()
      RETURNING customer_id
    `, [candidate.id])
    if (expired) {
      await client.query(`
        UPDATE order_items SET reserved_quantity = 0
        WHERE order_id = $1 AND reserved_quantity > 0
      `, [candidate.id])
      await client.query(`
        UPDATE customers SET abandoned_orders_count = abandoned_orders_count + 1 WHERE id = $1
      `, [expired.customer_id])
    }

    await client.query('COMMIT')
    return Boolean(expired)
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

export async function expireUnpaidOrders(pool: Pool, batchSize = 50, signal?: AbortSignal): Promise<number> {
  let expired = 0
  while (expired < batchSize && !signal?.aborted) {
    if (!await expireNextOrder(pool)) break
    expired++
  }
  return expired
}
