export type Currency = 'GBP' | 'EUR'

export type Product = {
  id: number
  name: string
  short_description: string
  price_minor: number | null
  available_quantity: number
  allow_selling_when_out_of_stock: boolean
}

export type Catalog = { currency: Currency; products: Product[] }

export type OrderSummary = {
  id: number
  created_at: string
  status: string
  payment_status: string
  currency: Currency
  total_minor: number
}

export type Refund = {
  order_id: number
  payment_attempt_id: number
  amount_minor: number
  currency: Currency
  provider_reference: string
  created_at: string
}

export type Order = OrderSummary & {
  refund?: Refund | null
  confirmation?: { recipient: string; subject: string; message_body: string; delivered_at: string } | null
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
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public details: { message?: string; productId?: number; availableQuantity?: number },
  ) {
    super(details.message ?? 'The request failed. Please try again.')
  }
}

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, options)
  if (!response.ok) {
    throw new ApiError(response.status, await response.json().catch(() => ({})))
  }
  return response.json()
}

export function customerPath(path: string, email: string) {
  return `${path}?${new URLSearchParams({ customerEmail: email })}`
}

export type PaymentOutcome = 'succeeded' | 'declined'

export function payOrder(orderId: number, email: string, outcome: PaymentOutcome, idempotencyKey: string) {
  return request<{ attempt: { result: PaymentOutcome }; order: Order }>(
    customerPath(`/orders/${orderId}/payment-attempts`, email),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outcome, idempotencyKey }),
    },
  )
}

export function requestFullRefund(orderId: number, email: string) {
  return request<Refund>(customerPath(`/orders/${orderId}/refunds`, email), { method: 'POST' })
}
