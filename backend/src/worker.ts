import { setTimeout } from 'node:timers/promises'
import { Pool } from 'pg'
import { expireUnpaidOrders } from './orders/expire.js'

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('DATABASE_URL is required.')

const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000, statement_timeout: 5000 })
pool.on('error', (error) => console.error('Worker database connection failed.', error))

const shutdown = new AbortController()
const { signal } = shutdown
const stop = () => shutdown.abort()
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

const pollIntervalMs = 5000
const expiryBatchSize = 50

try {
  while (!signal.aborted) {
    try {
      const expired = await expireUnpaidOrders(pool, expiryBatchSize, signal)
      if (expired > 0) console.log(`Expired ${expired} unpaid order(s).`)
    } catch (error) {
      console.error('Order expiry poll failed.', error)
    }

    try {
      await setTimeout(pollIntervalMs, undefined, { signal })
    } catch (error) {
      if (!signal.aborted) throw error
    }
  }
} finally {
  await pool.end()
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
}
