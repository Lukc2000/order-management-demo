import type { Pool } from 'pg'
import { serializeRefund } from '../payments/refund.js'
import type { Refund } from '../payments/refund.js'
import type { Currency } from './pricing.js'

export async function readCatalog(pool: Pool, customerEmail: string) {
  const { rows: [customer] } = await pool.query<{ currency: Currency }>(
    'SELECT order_currency AS currency FROM customers WHERE email = $1',
    [customerEmail],
  )
  if (!customer) return undefined

  const { rows: products } = await pool.query(`
    SELECT id, name, short_description, allow_selling_when_out_of_stock,
      GREATEST(0, stock_quantity - COALESCE(reservations.reserved, 0))::integer AS available_quantity,
      CASE WHEN $1 = 'GBP' THEN price_gbp_minor ELSE price_eur_minor END AS price_minor
    FROM products
    LEFT JOIN (
      SELECT product_id, SUM(reserved_quantity) AS reserved
      FROM order_items WHERE reserved_quantity > 0
      GROUP BY product_id
    ) AS reservations ON reservations.product_id = products.id
    ORDER BY id
  `, [customer.currency])
  return { currency: customer.currency, products }
}

type SavedOrderSummary = {
  id: number
  created_at: string
  status: string
  payment_status: string
  currency: Currency
  total_minor: number
}

type SavedOrder = SavedOrderSummary & {
  refund: Refund | null
  payment_deadline: string
  coupon_code: string | null
  vat_rate: number
  subtotal_minor: number
  discount_minor: number
  vat_minor: number
  items: {
    product_id: number
    product_name: string
    quantity: number
    reserved_quantity: number
    consumed_quantity: number
    backordered_quantity: number
    unit_price_minor: number
    discount_minor: number
    vat_minor: number
    total_minor: number
  }[]
  confirmation: { recipient: string; subject: string; message_body: string; delivered_at: string } | null
}

export async function listOrders(pool: Pool, customerEmail: string) {
  const { rows: [result] } = await pool.query<{ orders: SavedOrderSummary[] }>(`
    SELECT COALESCE((
      SELECT jsonb_agg(to_jsonb(summary) ORDER BY created_at DESC, id DESC)
      FROM (
        SELECT id, created_at, status, payment_status, currency, total_minor
        FROM orders WHERE customer_id = customers.id
      ) AS summary
    ), '[]'::jsonb) AS orders
    FROM customers WHERE email = $1
  `, [customerEmail])
  if (!result) return undefined
  return {
    orders: result.orders.map((order) => ({
      ...order,
      created_at: new Date(order.created_at).toISOString(),
    })),
  }
}

export async function readOrder(pool: Pick<Pool, 'query'>, customerEmail: string, orderId: string) {
  const { rows: [result] } = await pool.query<{ order: SavedOrder }>(`
    SELECT to_jsonb(saved_order) AS order FROM (
      SELECT orders.id, orders.created_at, orders.status, orders.payment_status,
        currency, payment_deadline, coupon_code, vat_rate,
        subtotal_minor, discount_minor, vat_minor, total_minor,
        (
          SELECT to_jsonb(confirmation) FROM (
            SELECT recipient, subject, message_body, delivered_at
            FROM order_confirmation_jobs WHERE order_id = orders.id AND status = 'delivered'
          ) AS confirmation
        ) AS confirmation,
        (SELECT to_jsonb(refunds) FROM refunds WHERE order_id = orders.id) AS refund,
        COALESCE((
          SELECT jsonb_agg(to_jsonb(item) ORDER BY product_id)
          FROM (
            SELECT product_id, product_name, quantity, reserved_quantity, consumed_quantity, backordered_quantity,
              unit_price_minor, discount_minor, vat_minor, total_minor
            FROM order_items WHERE order_id = orders.id
          ) AS item
        ), '[]'::jsonb) AS items
      FROM orders JOIN customers ON customers.id = orders.customer_id
      WHERE customers.email = $1 AND orders.id = $2
    ) AS saved_order
  `, [customerEmail, orderId])
  if (!result) return undefined
  const { order } = result
  return {
    ...order,
    created_at: new Date(order.created_at).toISOString(),
    payment_deadline: new Date(order.payment_deadline).toISOString(),
    refund: order.refund && serializeRefund(order.refund),
  }
}
