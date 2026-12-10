import type { Pool } from 'pg'
import { simulateEmailDelivery } from './simulator.js'

const maxAttempts = 3

export async function claimOrderConfirmationJobs(pool: Pool, batchSize: number) {
  // A claim moves the due time forward. If the worker stops, that time makes the job eligible again.
  const { rows } = await pool.query<{
    order_id: number; recipient: string; subject: string; message_body: string; attempt_count: number
  }>(`
    WITH due AS (
      SELECT order_id FROM order_confirmation_jobs
      WHERE status = 'pending' AND next_attempt_at <= statement_timestamp()
      ORDER BY next_attempt_at, order_id
      LIMIT $1
      FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE order_confirmation_jobs AS job
      SET attempt_count = LEAST(attempt_count + 1, $2),
        status = CASE WHEN attempt_count = $2 THEN 'failed' ELSE 'pending' END,
        next_attempt_at = CASE WHEN attempt_count < $2 THEN clock_timestamp() + interval '30 seconds' END
      FROM due
      WHERE job.order_id = due.order_id
      RETURNING job.*
    )
    SELECT order_id, recipient, subject, message_body, attempt_count
    FROM claimed WHERE status = 'pending'
  `, [batchSize, maxAttempts])
  return rows
}

export async function deliverOrderConfirmations(
  pool: Pool,
  batchSize: number,
  failFirstAttempt = false,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return
  const jobs = await claimOrderConfirmationJobs(pool, batchSize)
  for (const job of jobs) {
    if (signal?.aborted) break
    const delivery = simulateEmailDelivery(
      { to: job.recipient, subject: job.subject, text: job.message_body },
      failFirstAttempt && job.attempt_count === 1 ? 'temporary_failure' : 'delivered',
    )
    const delivered = delivery.status === 'delivered'
    const status = delivered ? 'delivered' : job.attempt_count < maxAttempts ? 'pending' : 'failed'

    // The attempt number prevents a worker with an expired claim from overwriting a newer attempt.
    // Marking the row delivered also creates the simulator's durable inbox entry.
    await pool.query(`
      UPDATE order_confirmation_jobs
      SET status = $3,
        next_attempt_at = CASE WHEN $3 = 'pending' THEN clock_timestamp() + interval '15 seconds' END,
        delivered_at = CASE WHEN $3 = 'delivered' THEN clock_timestamp() END
      WHERE order_id = $1 AND attempt_count = $2 AND status = 'pending'
        AND next_attempt_at > clock_timestamp()
    `, [job.order_id, job.attempt_count, status])
  }
}
