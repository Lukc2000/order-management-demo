import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApiError, customerPath, payOrder, request, requestFullRefund } from './api'
import type { Catalog, Currency, Order, OrderSummary, PaymentOutcome, Product } from './api'
import './styles.css'

const demoEmails = ['amelia.reed@example.com', 'finn.doyle@example.com']
const maxQuantity = 2_147_483_647
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

function money(amount: number, currency: Currency) {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amount / 100)
}

function statusLabel(status: string) {
  const label = status.replaceAll('_', ' ')
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError && error.status < 500) return error.message
  return 'Could not reach the order service. Please try again.'
}

type LoadState<T> = { data: T } | { error: string } | null

function ReadView<T>({ path, loading, children }: {
  path: string
  loading: string
  children: (data: T) => ReactNode
}) {
  const [result, setResult] = useState<LoadState<T>>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    request<T>(path, { signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) setResult({ data }) },
      (error: unknown) => { if (!controller.signal.aborted) setResult({ error: errorMessage(error) }) },
    )
    return () => controller.abort()
  }, [path, attempt])

  if (!result) return <p role="status">{loading}</p>
  if ('error' in result) return (
    <div>
      <p role="alert" className="error">{result.error}</p>
      <button onClick={() => { setResult(null); setAttempt(attempt + 1) }}>Try again</button>
    </div>
  )
  return children(result.data)
}

function Quantity({ label, value, onChange, disabled }: {
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  return <input aria-label={label} type="number" min="1" max={maxQuantity} step="1"
    required value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} />
}

function validQuantity(value: string) {
  const quantity = Number(value)
  return Number.isInteger(quantity) && quantity > 0 && quantity <= maxQuantity
}

function ProductCard({ product, currency, add, disabled }: {
  product: Product
  currency: Currency
  add: (quantity: number) => void
  disabled: boolean
}) {
  const [quantity, setQuantity] = useState('1')
  return (
    <article className="panel product">
      <h3>{product.name}</h3>
      <p>{product.short_description}</p>
      <strong>{product.price_minor === null ? `No ${currency} price` : money(product.price_minor, currency)}</strong>
      {product.price_minor !== null && (
        <form className="row" onSubmit={(event) => {
          event.preventDefault()
          if (validQuantity(quantity)) add(Number(quantity))
        }}>
          <Quantity label={`Quantity to add for ${product.name}`} value={quantity}
            onChange={setQuantity} disabled={disabled} />
          <button type="submit" disabled={disabled || !validQuantity(quantity)}>Add to cart</button>
        </form>
      )}
    </article>
  )
}

type Cart = Record<number, string>
type View = { name: 'catalog' } | { name: 'orders' } | { name: 'detail'; id: number; saved?: Order }

function Storefront({ catalog, cart, setCart, busy, error, checkout }: {
  catalog: Catalog
  cart: Cart
  setCart: (cart: Cart) => void
  busy: boolean
  error: string
  checkout: (coupon: string, products: Product[]) => Promise<void>
}) {
  const [coupon, setCoupon] = useState('')
  const [cartError, setCartError] = useState('')
  const { currency, products } = catalog
  const lines = Object.entries(cart).map(([id, quantity]) => ({
    id: Number(id), quantity, product: products.find((product) => product.id === Number(id)),
  }))
  const canCheckout = lines.length > 0 && lines.every(({ product, quantity }) =>
    product?.price_minor != null && validQuantity(quantity),
  )

  return (
    <div className="storefront">
      <section>
        <h2>Catalog</h2>
        <p>Prices in {currency}, excluding VAT.</p>
        {products.length === 0 && <p>No products are available.</p>}
        <div className="products">
          {products.map((product) => <ProductCard key={product.id} product={product}
            currency={currency} disabled={busy} add={(quantity) => {
              const current = cart[product.id]
              if (current !== undefined && !validQuantity(current)) {
                setCartError(`Enter a valid cart quantity for ${product.name} before adding more.`)
                return
              }
              const next = Number(current ?? 0) + quantity
              if (next > maxQuantity) {
                setCartError(`Reduce the quantity of ${product.name} before adding more.`)
                return
              }
              setCartError('')
              setCart({ ...cart, [product.id]: String(next) })
            }} />)}
        </div>
      </section>
      <section className="panel cart">
        <h2>Cart</h2>
        {lines.length === 0 ? <p>Your cart is empty.</p> : (
          <form onSubmit={(event) => {
            event.preventDefault()
            if (canCheckout) void checkout(coupon, products)
          }}>
            <ul className="lines">
              {lines.map(({ id, quantity, product }) => {
                const name = product?.name ?? `Product #${id}`
                return <li key={id}>
                  <strong>{name}</strong>
                  {product?.price_minor == null && <p>Unavailable in {currency}. Remove this item to check out.</p>}
                  <div className="row">
                    <Quantity label={`Cart quantity for ${name}`} value={quantity} disabled={busy}
                      onChange={(value) => { setCartError(''); setCart({ ...cart, [id]: value }) }} />
                    <button type="button" className="secondary" disabled={busy}
                      aria-label={`Remove ${name}`} onClick={() => {
                        const next = { ...cart }
                        delete next[id]
                        setCartError('')
                        setCart(next)
                      }}>Remove</button>
                  </div>
                </li>
              })}
            </ul>
            <label htmlFor="coupon">Coupon code (optional)</label>
            <input id="coupon" value={coupon} onChange={(event) => setCoupon(event.target.value)} disabled={busy} />
            <p>Final prices, discounts, VAT and stock are confirmed at checkout.</p>
            <button type="submit" disabled={busy || !canCheckout}>{busy ? 'Placing order…' : 'Place order'}</button>
          </form>
        )}
        {cartError && <p role="alert" className="error">{cartError}</p>}
        {error && <p role="alert" className="error">{error}</p>}
      </section>
    </div>
  )
}

const paymentLabels: Record<PaymentOutcome, string> = {
  succeeded: 'Simulate successful payment',
  declined: 'Simulate declined payment',
}

function OrderDetail({ initialOrder, email }: { initialOrder: Order; email: string }) {
  const [order, setOrder] = useState(initialOrder)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmRefund, setConfirmRefund] = useState(false)
  const submitting = useRef(false)
  const { currency } = order
  const deadline = Date.parse(order.payment_deadline)
  const [pastDeadline, setPastDeadline] = useState(() => Date.now() >= deadline)
  const awaitingPayment = order.status === 'pending_payment' && order.payment_status === 'pending'
  const canRefund = order.status === 'paid' && order.payment_status === 'paid' && !order.refund
  const storageKey = `payment-attempt:${email}:${order.id}`
  const [pendingOutcome, setPendingOutcome] = useState<PaymentOutcome | null>(() =>
    (Object.keys(paymentLabels) as PaymentOutcome[]).find((outcome) =>
      sessionStorage.getItem(`${storageKey}:${outcome}`),
    ) ?? null,
  )

  useEffect(() => {
    const timer = window.setTimeout(() => setPastDeadline(true), Math.max(0, deadline - Date.now()))
    return () => window.clearTimeout(timer)
  }, [deadline])

  async function pay(outcome: PaymentOutcome) {
    if (submitting.current || !awaitingPayment || Date.now() >= deadline) return
    const attemptKey = `${storageKey}:${outcome}`
    const idempotencyKey = sessionStorage.getItem(attemptKey) ?? crypto.randomUUID()
    sessionStorage.setItem(attemptKey, idempotencyKey)
    submitting.current = true
    setBusy(true)
    setPendingOutcome(outcome)
    setMessage('')
    setError('')
    try {
      const result = await payOrder(order.id, email, outcome, idempotencyKey)
      sessionStorage.removeItem(attemptKey)
      setPendingOutcome(null)
      setOrder(result.order)
      setMessage(result.attempt.result === 'succeeded' ? 'Payment succeeded.' : 'Payment declined.')
    } catch (failure) {
      if (failure instanceof ApiError && failure.status < 500 && failure.status !== 408) {
        sessionStorage.removeItem(attemptKey)
        setPendingOutcome(null)
        setError(failure.message)
        if (failure.status === 409) {
          const updated = await request<Order>(customerPath(`/orders/${order.id}`, email)).catch(() => undefined)
          if (updated) setOrder(updated)
        }
      } else {
        setError('The payment outcome is unknown. Retry the same action to check the result.')
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  async function refund() {
    if (submitting.current || !canRefund) return
    submitting.current = true
    setBusy(true)
    setMessage('')
    setError('')
    try {
      const refund = await requestFullRefund(order.id, email)
      setOrder({ ...order, status: 'refunded', payment_status: 'refunded', refund })
      setConfirmRefund(false)
      setMessage('Full refund completed.')
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        setError(`${failure.message} Reopen the order to check its current status.`)
      } else if (failure instanceof ApiError && failure.status === 404) {
        setError('Order unavailable. Check the selected customer and reopen the order.')
      } else {
        setError('Could not confirm the refund. Try again to check the result.')
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <section className="panel order">
      <h2>Order #{order.id}</h2>
      <dl>
        <div><dt>Order status</dt><dd>{statusLabel(order.status)}</dd></div>
        <div><dt>Payment status</dt><dd>{statusLabel(order.payment_status)}</dd></div>
        <div><dt>Payment deadline</dt><dd><time dateTime={order.payment_deadline}>{dateTime.format(new Date(order.payment_deadline))}</time></dd></div>
      </dl>
      {awaitingPayment && !pastDeadline && (
        <div className="row">
          {(Object.keys(paymentLabels) as PaymentOutcome[]).map((outcome) => (
            <button key={outcome} className={outcome === 'declined' ? 'secondary' : undefined}
              disabled={busy || (pendingOutcome !== null && pendingOutcome !== outcome)}
              onClick={() => void pay(outcome)}>
              {pendingOutcome === outcome && !busy ? `Retry: ${paymentLabels[outcome]}` : paymentLabels[outcome]}
            </button>
          ))}
        </div>
      )}
      {canRefund && (confirmRefund ? (
        <div>
          <p>Refund {money(order.total_minor, currency)} ({currency}) to the original payment?</p>
          <div className="row">
            <button disabled={busy} onClick={() => void refund()}>
              {busy ? 'Processing refund…' : 'Confirm full refund'}
            </button>
            <button className="secondary" disabled={busy} onClick={() => {
              setConfirmRefund(false)
              setError('')
            }}>Cancel</button>
          </div>
        </div>
      ) : <button onClick={() => { setConfirmRefund(true); setMessage(''); setError('') }}>
        Request full refund
      </button>)}
      {busy && awaitingPayment && <p role="status">Processing payment…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {awaitingPayment && pastDeadline && <p>The payment deadline has passed.</p>}
      <h3>Items</h3>
      <ul className="lines">
        {order.items.map((item) => <li key={item.product_id}>
          <div className="item-heading"><strong>{item.product_name}</strong><strong>{money(item.total_minor, currency)}</strong></div>
          <p>Quantity {item.quantity} · {money(item.unit_price_minor, currency)} each before VAT</p>
          <p>
            {(order.status === 'paid' || order.status === 'refunded') ? `Stock used ${item.consumed_quantity}` : `Reserved ${item.reserved_quantity}`}
            {' · '}Backordered {item.backordered_quantity}
          </p>
          <p>Discount {money(item.discount_minor, currency)} · VAT {money(item.vat_minor, currency)}</p>
        </li>)}
      </ul>
      <dl className="totals">
        <div><dt>Subtotal</dt><dd>{money(order.subtotal_minor, currency)}</dd></div>
        <div><dt>Discount{order.coupon_code && ` (${order.coupon_code})`}</dt><dd>{money(order.discount_minor, currency)}</dd></div>
        <div><dt>VAT ({order.vat_rate}%)</dt><dd>{money(order.vat_minor, currency)}</dd></div>
        <div><dt>Total</dt><dd>{money(order.total_minor, currency)}</dd></div>
      </dl>
      {order.refund && (
        <section>
          <h3>Full refund</h3>
          <dl>
            <div><dt>Refunded amount</dt><dd>{money(order.refund.amount_minor, order.refund.currency)} ({order.refund.currency})</dd></div>
            <div><dt>Refund reference</dt><dd>{order.refund.provider_reference}</dd></div>
            <div><dt>Refunded on</dt><dd><time dateTime={order.refund.created_at}>
              {dateTime.format(new Date(order.refund.created_at))}
            </time></dd></div>
          </dl>
        </section>
      )}
      {order.confirmation && (
        <section>
          <h3>Confirmation email</h3>
          <dl>
            <div><dt>Recipient</dt><dd>{order.confirmation.recipient}</dd></div>
            <div><dt>Subject</dt><dd>{order.confirmation.subject}</dd></div>
            <div><dt>Delivered</dt><dd><time dateTime={order.confirmation.delivered_at}>
              {dateTime.format(new Date(order.confirmation.delivered_at))}
            </time></dd></div>
          </dl>
          <p className="confirmation-body">{order.confirmation.message_body}</p>
        </section>
      )}
    </section>
  )
}

function App() {
  const [email, setEmail] = useState(demoEmails[0])
  const [draftEmail, setDraftEmail] = useState(email)
  const [view, setView] = useState<View>({ name: 'catalog' })
  const [cart, setCart] = useState<Cart>({})
  const [busy, setBusy] = useState(false)
  const [checkoutError, setCheckoutError] = useState('')
  const submitting = useRef(false)

  function selectCustomer(event: FormEvent) {
    event.preventDefault()
    if (submitting.current) return
    setEmail(draftEmail.trim())
    setCheckoutError('')
    if (view.name === 'detail') setView({ name: 'orders' })
  }

  async function checkout(coupon: string, products: Product[]) {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setCheckoutError('')
    try {
      const order = await request<Order>('/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerEmail: email,
          items: Object.entries(cart).map(([id, quantity]) => ({ productId: Number(id), quantity: Number(quantity) })),
          couponCode: coupon.trim() || undefined,
        }),
      })
      setCart({})
      setView({ name: 'detail', id: order.id, saved: order })
    } catch (error) {
      let message = errorMessage(error)
      if (error instanceof ApiError) {
        const { productId, availableQuantity } = error.details
        const name = products.find((product) => product.id === productId)?.name
        if (name && availableQuantity !== undefined) {
          message = `${name} has ${availableQuantity} available. ${availableQuantity > 0 ? 'Reduce the quantity or remove it.' : 'Remove it to continue.'}`
        } else if (name) {
          message = `${name}: ${message} Remove the item and try again.`
        } else if (message.includes('Coupon')) {
          message += ' Change or remove the coupon code and try again.'
        } else if (message === 'Customer not found.') {
          message += ' Select a demo customer and try again.'
        }
      }
      setCheckoutError(message)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <main>
      <header><h1>Order Management Demo</h1></header>
      <section className="panel customer">
        <form onSubmit={selectCustomer}>
          <label htmlFor="customer-email">Demo customer email</label>
          <div className="row">
            <input id="customer-email" type="email" list="demo-emails" required
              value={draftEmail} onChange={(event) => setDraftEmail(event.target.value)} disabled={busy} />
            <datalist id="demo-emails">{demoEmails.map((value) => <option key={value} value={value} />)}</datalist>
            <button type="submit" disabled={busy}>Use customer</button>
          </div>
        </form>
        <p>Viewing {email}. Email selection is for this local demo and provides no authentication.</p>
      </section>
      <nav className="row" aria-label="Store views">
        <button disabled={busy} aria-current={view.name === 'catalog' ? 'page' : undefined}
          onClick={() => setView({ name: 'catalog' })}>Catalog &amp; cart</button>
        <button disabled={busy} aria-current={view.name !== 'catalog' ? 'page' : undefined}
          onClick={() => setView({ name: 'orders' })}>{view.name === 'detail' ? 'Back to orders' : 'Orders'}</button>
      </nav>
      {view.name === 'catalog' && (
        <ReadView<Catalog> key={`catalog-${email}`} path={customerPath('/products', email)} loading="Loading catalog…">
          {(catalog) => <Storefront catalog={catalog} cart={cart} setCart={(next) => {
            setCart(next)
            setCheckoutError('')
          }} busy={busy} error={checkoutError} checkout={checkout} />}
        </ReadView>
      )}
      {view.name === 'orders' && (
        <section>
          <h2>Orders</h2>
          <ReadView<{ orders: OrderSummary[] }> key={`orders-${email}`}
            path={customerPath('/orders', email)} loading="Loading orders…">
            {({ orders }) => orders.length === 0 ? <p>This customer has no orders yet.</p> : (
              <ul className="lines order-list">
                {orders.map((order) => <li key={order.id} className="panel">
                  <div>
                    <strong>Order #{order.id} · {money(order.total_minor, order.currency)}</strong>
                    <p>{dateTime.format(new Date(order.created_at))}</p>
                    <p>{statusLabel(order.status)} · Payment {statusLabel(order.payment_status).toLowerCase()}</p>
                  </div>
                  <button onClick={() => setView({ name: 'detail', id: order.id })}
                    aria-label={`Open order #${order.id}`}>Open order</button>
                </li>)}
              </ul>
            )}
          </ReadView>
        </section>
      )}
      {view.name === 'detail' && (view.saved ? <OrderDetail key={view.id} initialOrder={view.saved} email={email} /> : (
        <ReadView<Order> key={`order-${email}-${view.id}`}
          path={customerPath(`/orders/${view.id}`, email)} loading="Loading order…">
          {(order) => <OrderDetail initialOrder={order} email={email} />}
        </ReadView>
      ))}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
