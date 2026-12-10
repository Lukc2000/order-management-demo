import assert from 'node:assert/strict'
import test from 'node:test'
import { priceLine, vatRates } from '../src/orders/pricing.js'

const product = { category: 'furniture', price_gbp_minor: 101, price_eur_minor: 200 }

test('pricing selects the customer currency and applies the delivery country VAT rate', () => {
  assert.deepEqual(priceLine(product, 2, 'GBP', vatRates.GB), {
    unit_price_minor: 101,
    discount_percentage: 0,
    vat_rate: 20,
    subtotal_minor: 202n,
    discount_minor: 0n,
    vat_minor: 40n,
    total_minor: 242n,
  })
  const euro = priceLine(product, 2, 'EUR', vatRates.IE)
  assert.equal(euro?.unit_price_minor, 200)
  assert.equal(euro.vat_minor, 92n)
  assert.equal(euro.total_minor, 492n)
})

test('zero is a valid unit price and a missing currency price is unavailable', () => {
  const freeProduct = { category: null, price_gbp_minor: 0, price_eur_minor: null }
  assert.equal(priceLine(freeProduct, 1, 'GBP', vatRates.GB)?.total_minor, 0n)
  assert.equal(priceLine(freeProduct, 1, 'EUR', vatRates.IE), null)
})

test('general coupons include uncategorised items and category coupons only discount matching items', () => {
  const general = { category: null, discount_percentage: 10 }
  const furniture = { category: 'furniture', discount_percentage: 15 }
  const uncategorised = { ...product, category: null }

  assert.equal(priceLine(uncategorised, 1, 'GBP', vatRates.GB, general)?.discount_minor, 10n)
  assert.equal(priceLine(product, 1, 'GBP', vatRates.GB, furniture)?.discount_minor, 15n)
  assert.equal(priceLine(uncategorised, 1, 'GBP', vatRates.GB, furniture)?.discount_minor, 0n)
})

test('the line discount rounds before VAT is calculated and rounded', () => {
  const discounted = priceLine(
    { ...product, price_eur_minor: 3 },
    1,
    'EUR',
    vatRates.IE,
    { category: null, discount_percentage: 20 },
  )
  assert.equal(discounted?.subtotal_minor, 3n)
  assert.equal(discounted.discount_minor, 1n)
  assert.equal(discounted.vat_minor, 0n)
  assert.equal(discounted.total_minor, 2n)

  const half = priceLine({ ...product, price_gbp_minor: 5 }, 1, 'GBP', vatRates.GB, {
    category: null,
    discount_percentage: 10,
  })
  assert.equal(half?.discount_minor, 1n)
})
