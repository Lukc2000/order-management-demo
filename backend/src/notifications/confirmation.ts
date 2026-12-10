import type { Pool } from 'pg'
import type { readOrder } from '../orders/read.js'

type SavedOrder = NonNullable<Awaited<ReturnType<typeof readOrder>>>

export async function enqueueOrderConfirmation(db: Pick<Pool, 'query'>, recipient: string, order: SavedOrder) {
  function money(amount: number) {
    const minor = BigInt(amount)
    return `${order.currency} ${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`
  }

  const subject = `Order #${order.id} confirmation`
  const body = [
    `Payment received for order #${order.id}.`,
    '',
    ...order.items.map((item) =>
      `${item.product_name} × ${item.quantity} at ${money(item.unit_price_minor)} each` +
      ` (discount ${money(item.discount_minor)}, VAT ${money(item.vat_minor)}, total ${money(item.total_minor)})`,
    ),
    '',
    `Subtotal: ${money(order.subtotal_minor)}`,
    `Discount${order.coupon_code ? ` (${order.coupon_code})` : ''}: ${money(order.discount_minor)}`,
    `VAT (${order.vat_rate}%): ${money(order.vat_minor)}`,
    `Total: ${money(order.total_minor)}`,
  ].join('\n')

  await db.query(`
    INSERT INTO order_confirmation_jobs (order_id, recipient, subject, message_body)
    VALUES ($1, $2, $3, $4)
  `, [order.id, recipient, subject, body])
}
