import type { Pool } from 'pg'
import { couponApplies, priceLine, vatRates } from './pricing.js'
import type { Country, Coupon, Currency } from './pricing.js'

export const maxQuantity = 2_147_483_647

export type OrderInput = {
  customerEmail: string
  items: { productId: number; quantity: number }[]
  couponCode?: string
}

type Customer = { id: number; delivery_country: Country; order_currency: Currency }
type Product = {
  id: number
  name: string
  stock_quantity: number
  allow_selling_when_out_of_stock: boolean
  category: string | null
  price_gbp_minor: number | null
  price_eur_minor: number | null
}
type GlobalCoupon = Coupon & { id: number; code: string; expired: boolean }

export class OrderError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public details?: { productId: number; availableQuantity?: number },
  ) {
    super(message)
  }
}

function minorUnits(amount: bigint) {
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new OrderError(400, 'Order amounts exceed the supported range.')
  }
  return Number(amount)
}

export async function createOrder(pool: Pool, input: OrderInput) {
  const quantities = new Map<number, number>()
  for (const { productId, quantity } of input.items) {
    const combined = (quantities.get(productId) ?? 0) + quantity
    if (combined > maxQuantity) {
      throw new OrderError(400, 'Combined quantity exceeds the supported range.', { productId })
    }
    quantities.set(productId, combined)
  }
  const productIds = [...quantities.keys()]

  const client = await pool.connect()
  let discardClient = false
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')

    const { rows: [customer] } = await client.query<Customer>(
      'SELECT id, delivery_country, order_currency FROM customers WHERE email = $1',
      [input.customerEmail],
    )
    if (!customer) throw new OrderError(404, 'Customer not found.')

    const { rows: products } = await client.query<Product>(
      `SELECT id, name, stock_quantity, allow_selling_when_out_of_stock, category, price_gbp_minor, price_eur_minor
       FROM products WHERE id = ANY($1::integer[]) ORDER BY id FOR UPDATE`,
      [productIds],
    )
    if (products.length !== productIds.length) {
      const found = new Set(products.map(({ id }) => id))
      const productId = productIds.find((id) => !found.has(id))!
      throw new OrderError(404, 'Product not found.', { productId })
    }

    // A separate statement sees reservations committed while this transaction waited for a lock.
    const { rows: reservations } = await client.query<{ product_id: number; reserved: string }>(`
      SELECT product_id, SUM(reserved_quantity) AS reserved
      FROM order_items
      WHERE product_id = ANY($1::integer[]) AND reserved_quantity > 0
      GROUP BY product_id
    `, [productIds])
    const reservedByProduct = new Map(reservations.map(({ product_id, reserved }) => [product_id, Number(reserved)]))

    let coupon: GlobalCoupon | undefined
    if (input.couponCode !== undefined) {
      const { rows } = await client.query<GlobalCoupon>(
        'SELECT id, code, expired, discount_percentage, category FROM discount_coupons WHERE code = $1',
        [input.couponCode],
      )
      const [candidate] = rows
      if (!candidate || candidate.expired) throw new OrderError(400, 'Coupon code is unknown or expired.')
      if (!products.some((product) => couponApplies(candidate, product))) {
        throw new OrderError(400, 'Coupon does not apply to any order item.')
      }
      coupon = candidate
    }

    const vatRate = vatRates[customer.delivery_country]
    const totals = { subtotal_minor: 0n, discount_minor: 0n, vat_minor: 0n, total_minor: 0n }
    const items = products.map((product) => {
      const productId = product.id
      const quantity = quantities.get(productId)!
      const price = priceLine(product, quantity, customer.order_currency, vatRate, coupon)
      if (!price) {
        throw new OrderError(400, `Product has no ${customer.order_currency} price.`, { productId })
      }

      const availableQuantity = Math.max(0, product.stock_quantity - (reservedByProduct.get(productId) ?? 0))
      if (quantity > availableQuantity && !product.allow_selling_when_out_of_stock) {
        throw new OrderError(409, 'Insufficient stock.', { productId, availableQuantity })
      }
      const reservedQuantity = Math.min(quantity, availableQuantity)

      totals.subtotal_minor += price.subtotal_minor
      totals.discount_minor += price.discount_minor
      totals.vat_minor += price.vat_minor
      totals.total_minor += price.total_minor
      return {
        ...price,
        product_id: productId,
        product_name: product.name,
        quantity,
        reserved_quantity: reservedQuantity,
        consumed_quantity: 0,
        backordered_quantity: quantity - reservedQuantity,
        subtotal_minor: minorUnits(price.subtotal_minor),
        discount_minor: minorUnits(price.discount_minor),
        vat_minor: minorUnits(price.vat_minor),
        total_minor: minorUnits(price.total_minor),
      }
    })

    const snapshot = {
      customer_id: customer.id,
      coupon_id: coupon?.id ?? null,
      coupon_code: coupon?.code ?? null,
      delivery_country: customer.delivery_country,
      currency: customer.order_currency,
      vat_rate: vatRate,
      subtotal_minor: minorUnits(totals.subtotal_minor),
      discount_minor: minorUnits(totals.discount_minor),
      vat_minor: minorUnits(totals.vat_minor),
      total_minor: minorUnits(totals.total_minor),
    }
    const { rows: [order] } = await client.query<{
      id: number; status: string; payment_status: string; created_at: Date; payment_deadline: Date
    }>(`
      INSERT INTO orders (
        customer_id, coupon_id, coupon_code, delivery_country, currency, vat_rate,
        subtotal_minor, discount_minor, vat_minor, total_minor, created_at, payment_deadline
      )
      SELECT customer_id, coupon_id, coupon_code, delivery_country, currency, vat_rate,
        subtotal_minor, discount_minor, vat_minor, total_minor,
        statement_timestamp(), statement_timestamp() + interval '10 minutes'
      FROM jsonb_populate_record(NULL::orders, $1)
      RETURNING id, status, payment_status, created_at, payment_deadline
    `, [JSON.stringify(snapshot)])

    await client.query(`
      INSERT INTO order_items (
        order_id, product_id, product_name, quantity, reserved_quantity, backordered_quantity,
        unit_price_minor, discount_percentage, vat_rate, subtotal_minor, discount_minor, vat_minor, total_minor
      )
      SELECT $1, product_id, product_name, quantity, reserved_quantity, backordered_quantity,
        unit_price_minor, discount_percentage, vat_rate, subtotal_minor, discount_minor, vat_minor, total_minor
      FROM jsonb_populate_recordset(NULL::order_items, $2)
    `, [order.id, JSON.stringify(items)])

    await client.query('COMMIT')
    return { ...order, ...snapshot, items }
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
