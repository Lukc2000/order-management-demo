import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApiError, customerPath, payOrder, request, requestFullRefund } from './api'
import type { Catalog, Currency, Order, OrderSummary, PaymentOutcome, Product } from './api'
import './styles.css'

const demoCustomers = [
  { email: 'amelia.reed@example.com', label: 'Amelia Reed · GBP' },
  { email: 'finn.doyle@example.com', label: 'Finn Doyle · EUR' },
]
const maxQuantity = 2_147_483_647
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

function money(amount: number, currency: Currency) {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amount / 100)
}

function unitPrice(amount: number | null, currency: Currency) {
  if (amount === null) return `Unavailable in ${currency}`
  return amount === 0 ? 'Free' : money(amount, currency)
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

function Quantity({ label, productName, value, increaseLimit, onChange, disabled }: {
  label: string
  productName: string
  value: string
  increaseLimit: number
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const quantity = Number(value)
  const valid = validQuantity(value)

  return (
    <div className="quantity">
      <button type="button" className="secondary" aria-label={`Decrease quantity for ${productName}`}
        disabled={disabled || !valid || quantity <= 1} onClick={() => onChange(String(quantity - 1))}>−</button>
      <input aria-label={label} type="number" inputMode="numeric" min="1" max={maxQuantity} step="1"
        required value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} />
      <button type="button" className="secondary" aria-label={`Increase quantity for ${productName}`}
        disabled={disabled || (!valid && value !== '') || quantity >= increaseLimit}
        onClick={() => onChange(String(quantity + 1))}>+</button>
    </div>
  )
}

function validQuantity(value: string) {
  const quantity = Number(value)
  return Number.isInteger(quantity) && quantity > 0 && quantity <= maxQuantity
}

function ProductCard({ product, currency, cartQuantity, add, disabled }: {
  product: Product
  currency: Currency
  cartQuantity: string
  add: (quantity: number) => void
  disabled: boolean
}) {
  const [quantity, setQuantity] = useState('1')
  const { available_quantity: available, allow_selling_when_out_of_stock: backorders } = product
  const canAdd = product.price_minor !== null && (available > 0 || backorders)
  const increaseLimit = (backorders ? maxQuantity : available) - Number(cartQuantity)
  return (
    <article className="panel product">
      <h3>{product.name}</h3>
      <p className="description">{product.short_description}</p>
      <strong className={product.price_minor === null ? 'price unavailable' : 'price'}>{unitPrice(product.price_minor, currency)}</strong>
      <p className={available > 0 || backorders ? 'available' : 'muted'}>
        {available > 0 ? `${available} in stock` : backorders ? 'Available to backorder' : 'Out of stock'}
        {available > 0 && backorders && ' · Backorders accepted'}
      </p>
      <form className="row product-actions" onSubmit={(event) => {
        event.preventDefault()
        if (canAdd && validQuantity(quantity)) add(Number(quantity))
      }}>
        <Quantity label={`Quantity to add for ${product.name}`} productName={product.name} value={quantity}
          increaseLimit={increaseLimit}
          onChange={setQuantity} disabled={disabled || !canAdd} />
        <button type="submit" disabled={disabled || !canAdd || !validQuantity(quantity)}>Add to cart</button>
      </form>
    </article>
  )
}

type Cart = Record<number, string>
type View = { name: 'catalog' | 'cart' | 'orders' } | { name: 'detail'; id: number; saved?: Order }

function Storefront({ catalog, cart, setCart, cartView, browse, coupon, setCoupon, busy, error, checkout }: {
  catalog: Catalog
  cart: Cart
  setCart: (cart: Cart) => void
  cartView: boolean
  browse: () => void
  coupon: string
  setCoupon: (coupon: string) => void
  busy: boolean
  error: string
  checkout: (coupon: string, products: Product[]) => Promise<void>
}) {
  const [feedback, setFeedback] = useState('')
  const [cartError, setCartError] = useState('')

  useEffect(() => {
    if (!feedback && !cartError) return
    const timeout = window.setTimeout(() => {
      setFeedback('')
      setCartError('')
    }, 5000)
    return () => window.clearTimeout(timeout)
  }, [feedback, cartError])

  const { currency, products } = catalog
  const lines = Object.entries(cart).map(([id, quantity]) => ({
    id: Number(id), quantity, product: products.find((product) => product.id === Number(id)),
  }))
  const canCheckout = lines.length > 0 && lines.every(({ product, quantity }) =>
    product?.price_minor != null && validQuantity(quantity),
  )
  const subtotal = lines.reduce((sum, { product, quantity }) =>
    sum + (validQuantity(quantity) ? (product?.price_minor ?? 0) * Number(quantity) : 0), 0)

  function addProduct(product: Product, quantity: number) {
    const current = cart[product.id]
    const next = Number(current ?? 0) + quantity
    setFeedback('')
    if ((current !== undefined && !validQuantity(current)) || next > maxQuantity) {
      setCartError(`Adjust the cart quantity for ${product.name} before adding more.`)
      return
    }
    if (!product.allow_selling_when_out_of_stock && next > product.available_quantity) {
      setCartError(`Only ${product.available_quantity} in stock for ${product.name}.`)
      return
    }
    setCartError('')
    setCart({ ...cart, [product.id]: String(next) })
    setFeedback(`Added ${quantity} × ${product.name} · ${next} in cart`)
  }

  return (
    <div className={cartView ? 'storefront cart-view' : 'storefront catalog-view'}>
      <section hidden={cartView} aria-labelledby="catalog-heading">
        <h1 id="catalog-heading">Catalog</h1>
        <p className="muted">Prices in {currency}, before VAT</p>
        <div className="feedback">
          <div role="status">{feedback}</div>
          {cartError && <p role="alert" className="error">{cartError}</p>}
        </div>
        {products.length === 0 && <p className="panel">No products are available.</p>}
        <div className="products">
          {products.map((product) => <ProductCard key={product.id} product={product}
            currency={currency} cartQuantity={cart[product.id] ?? '0'}
            disabled={busy} add={(quantity) => addProduct(product, quantity)} />)}
        </div>
      </section>
      <section className="panel cart" aria-labelledby="cart-heading">
        {cartView ? <h1 id="cart-heading" tabIndex={-1}>Cart</h1> : <h2 id="cart-heading" tabIndex={-1}>Cart</h2>}
        {lines.length === 0 ? <>
          <p className="muted">Your cart is empty.</p>
          {cartView && <button className="secondary" onClick={browse}>Browse catalog</button>}
        </> : (
          <form onSubmit={(event) => {
            event.preventDefault()
            if (canCheckout) void checkout(coupon, products)
          }}>
            <ul className="lines cart-lines">
              {lines.map(({ id, quantity, product }) => {
                const name = product?.name ?? `Product #${id}`
                const increaseLimit = product?.price_minor == null ? 0
                  : product.allow_selling_when_out_of_stock ? maxQuantity : product.available_quantity
                return <li key={id}>
                  <div className="item-heading">
                    <strong>{name}</strong>
                    {product?.price_minor != null && <span>{unitPrice(product.price_minor, currency)} each</span>}
                  </div>
                  {product?.price_minor == null && <p>Unavailable in {currency}. Remove this item to check out.</p>}
                  <div className="row">
                    <Quantity label={`Cart quantity for ${name}`} productName={name} value={quantity}
                      increaseLimit={increaseLimit} disabled={busy}
                      onChange={(value) => { setCartError(''); setCart({ ...cart, [id]: value }) }} />
                    <button type="button" className="text-button" disabled={busy}
                      aria-label={`Remove ${name}`} onClick={(event) => {
                        const nextFocus = event.currentTarget.closest('li')?.nextElementSibling?.querySelector('input')
                          ?? event.currentTarget.closest('li')?.previousElementSibling?.querySelector('input')
                        const next = { ...cart }
                        delete next[id]
                        setCartError('')
                        setFeedback('')
                        setCart(next)
                        if (nextFocus) nextFocus.focus()
                        else document.getElementById('cart-heading')?.focus()
                      }}>Remove</button>
                  </div>
                </li>
              })}
            </ul>
            <div className="checkout-summary">
              <div className="item-heading subtotal">
                <strong>Subtotal</strong><strong>{canCheckout ? money(subtotal, currency) : '—'}</strong>
              </div>
              <p className="muted subtotal-note">Before discounts and VAT</p>
              <label htmlFor="coupon">Coupon code <span className="muted">(optional)</span></label>
              <input id="coupon" autoCapitalize="characters" spellCheck={false} value={coupon} onChange={(event) => setCoupon(event.target.value)} disabled={busy} />
              {error && <p role="alert" className="error">{error}</p>}
              <button type="submit" disabled={busy || !canCheckout}>{busy ? 'Placing order…' : 'Place order'}</button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}

const paymentLabels: Record<PaymentOutcome, string> = {
  succeeded: 'Simulate successful payment',
  declined: 'Simulate declined payment',
}

function OrderDetail({ initialOrder, email, justPlaced }: { initialOrder: Order; email: string; justPlaced?: boolean }) {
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
    <section className="order">
      <header className="order-heading">
        <h1>Order #{order.id}</h1>
        <p className="muted"><time dateTime={order.created_at}>{dateTime.format(new Date(order.created_at))}</time></p>
      </header>
      <div className="order-grid">
        <section className="panel payment">
          <h2>Payment</h2>
          {justPlaced && awaitingPayment && !pastDeadline && <p>Order placed. Simulate payment to complete it.</p>}
          <dl>
            <div><dt>Order status</dt><dd>{statusLabel(order.status)}</dd></div>
            <div><dt>Payment status</dt><dd><span className="payment-status" data-status={order.payment_status}>{statusLabel(order.payment_status)}</span></dd></div>
            <div><dt>Total including VAT</dt><dd className="payment-total">{money(order.total_minor, currency)}</dd></div>
            {awaitingPayment && <div><dt>Payment deadline</dt><dd><time dateTime={order.payment_deadline}>{dateTime.format(new Date(order.payment_deadline))}</time></dd></div>}
          </dl>
          {awaitingPayment && !pastDeadline && (
            <div className="row payment-actions">
              {(Object.keys(paymentLabels) as PaymentOutcome[]).map((outcome) => (
                <button key={outcome} className={outcome === 'declined' ? 'secondary' : undefined}
                  disabled={busy || (pendingOutcome !== null && pendingOutcome !== outcome)}
                  onClick={() => void pay(outcome)}>
                  {pendingOutcome === outcome && !busy ? `Retry: ${paymentLabels[outcome]}` : paymentLabels[outcome]}
                </button>
              ))}
            </div>
          )}
          {busy && awaitingPayment && <p role="status">Processing payment…</p>}
          {message && <p role="status">{message}</p>}
          {!canRefund && error && <p role="alert" className="error">{error}</p>}
          {awaitingPayment && pastDeadline && <p>The payment deadline has passed.</p>}
        </section>
        {order.confirmation && (
          <section className="panel order-record">
            <h2>Confirmation email</h2>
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
        <section className="panel order-items">
          <h2>Items</h2>
          <ul className="lines">
            {order.items.map((item) => <li key={item.product_id}>
              <div className="item-heading"><strong>{item.product_name}</strong><strong aria-label={`Line total including VAT ${money(item.total_minor, currency)}`}>{money(item.total_minor, currency)}</strong></div>
              <p>Quantity {item.quantity} · {money(item.unit_price_minor, currency)} each before VAT</p>
              <p>
                {(order.status === 'paid' || order.status === 'refunded') ? `Stock used ${item.consumed_quantity}` : `Reserved ${item.reserved_quantity}`}
                {' · '}Backordered {item.backordered_quantity}
              </p>
              <p>Discount {money(item.discount_minor, currency)} · VAT {money(item.vat_minor, currency)}</p>
            </li>)}
          </ul>
        </section>
        <section className="panel order-totals">
          <h2>Order totals</h2>
          <dl className="totals">
            <div><dt>Subtotal</dt><dd>{money(order.subtotal_minor, currency)}</dd></div>
            <div><dt>Discount{order.coupon_code && ` (${order.coupon_code})`}</dt><dd>{money(order.discount_minor, currency)}</dd></div>
            <div><dt>VAT ({order.vat_rate}%)</dt><dd>{money(order.vat_minor, currency)}</dd></div>
            <div><dt>Total</dt><dd>{money(order.total_minor, currency)}</dd></div>
          </dl>
        </section>
        {canRefund && (
          <section className="panel order-record refund">
            <h2>Full refund</h2>
            {confirmRefund ? (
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
            ) : <button className="secondary refund-action" onClick={() => { setConfirmRefund(true); setMessage(''); setError('') }}>
              Request full refund
            </button>}
            {error && <p role="alert" className="error">{error}</p>}
          </section>
        )}
        {order.refund && (
          <section className="panel order-record">
            <h2>Full refund</h2>
            <dl>
              <div><dt>Refunded amount</dt><dd>{money(order.refund.amount_minor, order.refund.currency)} ({order.refund.currency})</dd></div>
              <div><dt>Refund reference</dt><dd>{order.refund.provider_reference}</dd></div>
              <div><dt>Refunded on</dt><dd><time dateTime={order.refund.created_at}>
                {dateTime.format(new Date(order.refund.created_at))}
              </time></dd></div>
            </dl>
          </section>
        )}
      </div>
    </section>
  )
}

function App() {
  const [email, setEmail] = useState(demoCustomers[0].email)
  const [coupon, setCoupon] = useState('')
  const [view, setView] = useState<View>({ name: 'catalog' })
  const [cart, setCart] = useState<Cart>({})
  const [busy, setBusy] = useState(false)
  const [checkoutError, setCheckoutError] = useState('')
  const submitting = useRef(false)

  const main = useRef<HTMLElement>(null)
  const focusView = useRef(false)
  const cartCount = Object.values(cart).reduce((sum, quantity) =>
    sum + (validQuantity(quantity) ? Number(quantity) : 0), 0)

  useEffect(() => {
    if (focusView.current) {
      window.scrollTo(0, 0)
      main.current?.focus({ preventScroll: true })
      focusView.current = false
    }
  }, [view])

  function navigate(next: View) {
    focusView.current = true
    setView(next)
  }

  function selectCustomer(next: string) {
    if (submitting.current || next === email) return
    setEmail(next)
    setCart({})
    setCoupon('')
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
      setCoupon('')
      navigate({ name: 'detail', id: order.id, saved: order })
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
    <>
      <header className="site-header">
        <div className="shell header-content">
          <div>
            <div className="brand">Workspace Supply</div>
            <p className="muted">Local demo storefront</p>
          </div>
          <div className="customer">
            <label htmlFor="customer-email">Demo customer</label>
            <div className="select-control">
              <select id="customer-email" value={email} onChange={(event) => selectCustomer(event.target.value)} disabled={busy}>
                {demoCustomers.map(({ email, label }) => <option key={email} value={email}>{label}</option>)}
              </select>
            </div>
          </div>
        </div>
      </header>
      <div className="navigation">
        <nav className="shell row" aria-label="Store views">
          <button disabled={busy} aria-current={view.name === 'catalog' ? 'page' : undefined}
            onClick={() => navigate({ name: 'catalog' })}>Catalog</button>
          <button disabled={busy} aria-current={view.name === 'orders' || view.name === 'detail' ? 'page' : undefined}
            onClick={() => navigate({ name: 'orders' })}>Orders</button>
          <button disabled={busy} aria-current={view.name === 'cart' ? 'page' : undefined}
            onClick={() => navigate({ name: 'cart' })}>Cart <span className="cart-count">{cartCount}</span></button>
        </nav>
      </div>
      <main className="shell" ref={main} tabIndex={-1}>
        {(view.name === 'catalog' || view.name === 'cart') && (
          <ReadView<Catalog> key={email} path={customerPath('/products', email)} loading="Loading products…">
            {(catalog) => <Storefront catalog={catalog} cart={cart} setCart={(next) => {
              setCart(next)
              setCheckoutError('')
            }} cartView={view.name === 'cart'} browse={() => navigate({ name: 'catalog' })}
              coupon={coupon} setCoupon={(value) => { setCoupon(value); setCheckoutError('') }}
              busy={busy} error={checkoutError} checkout={checkout} />}
          </ReadView>
        )}
        {view.name === 'orders' && (
          <section>
            <h1>Orders</h1>
            <ReadView<{ orders: OrderSummary[] }> key={`orders-${email}`}
              path={customerPath('/orders', email)} loading="Loading orders…">
              {({ orders }) => orders.length === 0 ? <p className="panel">This customer has no orders yet.</p> : (
                <ul className="lines order-list">
                  {orders.map((order) => <li key={order.id} className="panel">
                    <div>
                      <strong>Order #{order.id}</strong>
                      <p className="muted"><time dateTime={order.created_at}>{dateTime.format(new Date(order.created_at))}</time></p>
                    </div>
                    <span className="order-status" data-status={order.status}>{statusLabel(order.status)}</span>
                    <strong className="order-total">{money(order.total_minor, order.currency)}</strong>
                    <button className="secondary" onClick={() => navigate({ name: 'detail', id: order.id })}
                      aria-label={`Open order #${order.id}`}>Open order</button>
                  </li>)}
                </ul>
              )}
            </ReadView>
          </section>
        )}
        {view.name === 'detail' && (view.saved ? <OrderDetail key={view.id} initialOrder={view.saved} email={email} justPlaced /> : (
          <ReadView<Order> key={`order-${email}-${view.id}`}
            path={customerPath(`/orders/${view.id}`, email)} loading="Loading order…">
            {(order) => <OrderDetail initialOrder={order} email={email} />}
          </ReadView>
        ))}
      </main>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
