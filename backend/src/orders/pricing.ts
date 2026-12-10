export type Country = 'GB' | 'IE'
export type Currency = 'GBP' | 'EUR'

type ProductPrices = {
  price_gbp_minor: number | null
  price_eur_minor: number | null
  category: string | null
}

export type Coupon = {
  discount_percentage: number
  category: string | null
}

export const vatRates: Record<Country, number> = { GB: 20, IE: 23 }

export function couponApplies(coupon: Coupon, product: ProductPrices) {
  return coupon.category === null || coupon.category === product.category
}

function percentage(amount: bigint, rate: number) {
  return (amount * BigInt(rate) + 50n) / 100n
}

export function priceLine(
  product: ProductPrices,
  quantity: number,
  currency: Currency,
  vatRate: number,
  coupon?: Coupon,
) {
  const unitPrice = currency === 'GBP' ? product.price_gbp_minor : product.price_eur_minor
  if (unitPrice === null) return null

  const discountPercentage = coupon && couponApplies(coupon, product) ? coupon.discount_percentage : 0
  const subtotal = BigInt(unitPrice) * BigInt(quantity)
  const discount = percentage(subtotal, discountPercentage)
  const vat = percentage(subtotal - discount, vatRate)

  return {
    unit_price_minor: unitPrice,
    discount_percentage: discountPercentage,
    vat_rate: vatRate,
    subtotal_minor: subtotal,
    discount_minor: discount,
    vat_minor: vat,
    total_minor: subtotal - discount + vat,
  }
}
