import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'
import test from 'node:test'
import { Pool } from 'pg'
import { buildApp } from '../src/app.js'
import { claimOrderConfirmationJobs, deliverOrderConfirmations } from '../src/notifications/deliver.js'
import { expireUnpaidOrders } from '../src/orders/expire.js'

const databaseUrl = process.env.TEST_DATABASE_URL

test('order routes in PostgreSQL', { skip: databaseUrl ? false : 'Set TEST_DATABASE_URL to an isolated PostgreSQL database.' }, async (t) => {
  assert.ok(databaseUrl)
  const schema = `orders_test_${randomUUID().replaceAll('-', '')}`
  const admin = new Pool({ connectionString: databaseUrl })

  const url = new URL(databaseUrl)
  url.searchParams.set('options', `-c search_path=${schema}`)
  url.searchParams.set('application_name', schema)
  const db = new Pool({ connectionString: url.href })
  const app = buildApp(url.href)
  t.after(async () => {
    await app.close()
    await db.end()
    try {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    } finally {
      await admin.end()
    }
  })

  await admin.query(`CREATE SCHEMA ${schema}`)
  for (const file of ['migrations/001_initial_schema.sql', 'migrations/002_create_orders.sql',
    'migrations/003_snapshot_order_item_names.sql', 'migrations/004_create_payment_attempts.sql',
    'migrations/005_index_pending_payment_deadlines.sql',
    'migrations/006_create_order_confirmation_jobs.sql', 'migrations/007_create_refunds.sql', 'seed.sql']) {
    await db.query(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'))
  }
  const { rows: products } = await db.query<{ sku: string; id: number }>('SELECT sku, id FROM products')
  const ids = Object.fromEntries(products.map(({ sku, id }) => [sku, id]))
  const desk = ids['OAK-DESK']
  const lamp = ids['DESK-LAMP']
  const ties = ids['CABLE-TIES']
  const post = (
    items: { productId: number; quantity: number }[],
    couponCode?: string,
    customerEmail = 'amelia.reed@example.com',
  ) => app.inject({ method: 'POST', url: '/orders', payload: { customerEmail, items, couponCode } })

  await t.test('returns an empty list for a demo customer without orders', async () => {
    const response = await app.inject({
      method: 'GET', url: '/orders', query: { customerEmail: 'amelia.reed@example.com' },
    })
    assert.equal(response.statusCode, 200, response.body)
    assert.deepEqual(response.json(), { orders: [] })
  })

  let ameliaOrderId: number
  let finnOrderId: number

  await t.test('persists combined items, pricing, statuses, and the payment deadline', async () => {
    const response = await post([
      { productId: desk, quantity: 1 },
      { productId: desk, quantity: 1 },
      { productId: lamp, quantity: 1 },
    ], 'FURNITURE15')
    assert.equal(response.statusCode, 201, response.body)
    const order = response.json()
    ameliaOrderId = order.id
    assert.equal(order.status, 'pending_payment')
    assert.equal(order.payment_status, 'pending')
    assert.equal(order.currency, 'GBP')
    assert.equal(order.payment_deadline, new Date(Date.parse(order.created_at) + 600_000).toISOString())
    assert.equal(order.total_minor, 34_596)
    assert.deepEqual(order.items.map((item: { quantity: number; discount_minor: number }) =>
      [item.quantity, item.discount_minor]), [[2, 4470], [1, 0]])

    const { rows: [stored] } = await db.query(`
      SELECT to_jsonb(orders) AS order, (
        SELECT jsonb_agg(to_jsonb(order_items) - 'order_id' ORDER BY product_id)
        FROM order_items WHERE order_id = orders.id
      ) AS items, payment_deadline - created_at = interval '10 minutes' AS correct_deadline
      FROM orders WHERE id = $1
    `, [order.id])
    assert.equal(stored.correct_deadline, true)
    assert.deepEqual({
      ...stored.order,
      created_at: new Date(stored.order.created_at).toISOString(),
      payment_deadline: new Date(stored.order.payment_deadline).toISOString(),
      items: stored.items,
    }, order)
  })

  await t.test('catalog reports unreserved stock, backorder eligibility, and currency pricing', async () => {
    for (const [customerEmail, currency, tiesPrice] of [
      ['amelia.reed@example.com', 'GBP', 0],
      ['finn.doyle@example.com', 'EUR', null],
    ] as const) {
      const response = await app.inject({ method: 'GET', url: '/products', query: { customerEmail } })
      assert.equal(response.statusCode, 200, response.body)
      const catalog = response.json()
      assert.equal(catalog.currency, currency)
      assert.deepEqual(catalog.products.map((product: {
        id: number; available_quantity: number; allow_selling_when_out_of_stock: boolean
      }) => [product.id, product.available_quantity, product.allow_selling_when_out_of_stock]), [
        [desk, 6, false], [lamp, 0, true], [ties, 0, false],
      ])
      assert.equal(catalog.products.find((product: { id: number }) => product.id === ties).price_minor, tiesPrice)
    }
  })

  await t.test('reserves available units and backorders the remainder without reducing stock', async () => {
    await db.query('UPDATE products SET stock_quantity = 2 WHERE id = $1', [lamp])
    const response = await post([{ productId: lamp, quantity: 5 }], 'WELCOME10', 'finn.doyle@example.com')
    assert.equal(response.statusCode, 201, response.body)
    const order = response.json()
    finnOrderId = order.id
    assert.equal(order.currency, 'EUR')
    assert.equal(order.vat_minor, 4347)
    const { rows: [item] } = await db.query(`
      SELECT reserved_quantity, backordered_quantity, stock_quantity
      FROM order_items JOIN products ON products.id = product_id WHERE order_id = $1
    `, [order.id])
    assert.deepEqual(item, { reserved_quantity: 2, backordered_quantity: 3, stock_quantity: 2 })
  })

  await t.test('rejects invalid input, unknown records, invalid coupons, and missing prices', async () => {
    assert.equal((await post([{ productId: desk, quantity: 0 }])).statusCode, 400)
    assert.equal((await post([])).statusCode, 400)
    assert.equal((await post([{ productId: desk, quantity: 1 }], undefined, 'unknown@example.com')).statusCode, 404)
    assert.equal((await post([{ productId: 999, quantity: 1 }])).statusCode, 404)
    for (const code of ['UNKNOWN', 'SPRING5', 'ELECTRONICS20']) {
      assert.equal((await post([{ productId: desk, quantity: 1 }], code)).statusCode, 400)
    }
    const missingPrice = await post([{ productId: ties, quantity: 1 }], undefined, 'finn.doyle@example.com')
    assert.equal(missingPrice.statusCode, 400)
    assert.match(missingPrice.json().message, /no EUR price/)
  })

  await t.test('insufficient stock rejects the entire order and reports availability', async () => {
    const counts = `SELECT (SELECT count(*) FROM orders) AS orders,
      (SELECT count(*) FROM order_items) AS items,
      (SELECT sum(reserved_quantity) FROM order_items) AS reserved`
    const before = (await db.query(counts)).rows
    const response = await post([
      { productId: lamp, quantity: 1 },
      { productId: desk, quantity: 4 },
      { productId: desk, quantity: 3 },
    ])
    assert.equal(response.statusCode, 409)
    assert.equal(response.json().availableQuantity, 6)
    assert.deepEqual((await db.query(counts)).rows, before)
  })

  await t.test('lists and opens only the selected customer’s orders using saved item data', async () => {
    const read = (path: string, customerEmail = 'amelia.reed@example.com') =>
      app.inject({ method: 'GET', url: path, query: { customerEmail } })
    const response = await post([{ productId: desk, quantity: 1 }], 'WELCOME10')
    assert.equal(response.statusCode, 201, response.body)
    const created = response.json()

    const list = await read('/orders')
    assert.equal(list.statusCode, 200, list.body)
    assert.deepEqual(list.json().orders.map((order: { id: number }) => order.id), [created.id, ameliaOrderId])
    assert.equal(list.json().orders[0].total_minor, created.total_minor)
    assert.equal(list.json().orders[0].created_at, created.created_at)
    const otherOrders = await read('/orders', 'finn.doyle@example.com')
    assert.equal(otherOrders.statusCode, 200, otherOrders.body)
    assert.deepEqual(otherOrders.json().orders.map((order: { id: number }) => order.id), [finnOrderId])

    await db.query("UPDATE products SET name = 'Renamed desk', price_gbp_minor = 19900 WHERE id = $1", [desk])
    const detail = await read(`/orders/${created.id}`)
    assert.equal(detail.statusCode, 200, detail.body)
    const order = detail.json()
    for (const field of ['id', 'status', 'payment_status', 'currency', 'coupon_code', 'vat_rate',
      'created_at', 'payment_deadline', 'subtotal_minor', 'discount_minor', 'vat_minor', 'total_minor']) {
      assert.equal(order[field], created[field], field)
    }
    assert.deepEqual(order.items, [{
      product_id: desk,
      product_name: 'Oak Writing Desk',
      quantity: 1,
      reserved_quantity: 1,
      consumed_quantity: 0,
      backordered_quantity: 0,
      unit_price_minor: 14900,
      discount_minor: 1490,
      vat_minor: 2682,
      total_minor: 16092,
    }])

    const foreign = await read(`/orders/${created.id}`, 'finn.doyle@example.com')
    const missing = await read('/orders/2147483647')
    assert.equal(foreign.statusCode, 404)
    assert.equal(missing.statusCode, 404)
    assert.deepEqual(foreign.json(), missing.json())
    assert.equal((await read('/orders', 'unknown@example.com')).statusCode, 404)
    assert.equal((await app.inject('/orders')).statusCode, 400)
    assert.equal((await read('/orders/9999999999')).statusCode, 404)

    const catalog = await read('/products', 'finn.doyle@example.com')
    assert.equal(catalog.statusCode, 200, catalog.body)
    assert.equal(catalog.json().currency, 'EUR')
    assert.equal(catalog.json().products.find((product: { id: number }) => product.id === desk).price_minor, 17500)
    assert.equal(catalog.json().products.find((product: { id: number }) => product.id === ties).price_minor, null)
  })

  await t.test('concurrent orders for the last unit create exactly one reservation', async () => {
    await db.query('UPDATE products SET stock_quantity = 1 WHERE id = $1', [ties])
    const lock = await db.connect()
    let responses: Promise<Awaited<ReturnType<typeof post>>[]> | undefined
    try {
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [ties])
      const items = [{ productId: ties, quantity: 1 }]
      responses = Promise.all([post(items), post(items)])

      // Keep the lock until both requests are waiting on PostgreSQL row locks.
      const deadline = Date.now() + 5000
      while (true) {
        const { rows: [{ waiting }] } = await db.query<{ waiting: number }>(`
          SELECT count(*)::integer AS waiting FROM pg_stat_activity
          WHERE datname = current_database()
            AND cardinality(pg_blocking_pids(pid)) > 0
            AND query LIKE '%FROM products%FOR UPDATE'
            AND application_name = $1
        `, [schema])
        if (waiting === 2) break
        assert.ok(Date.now() < deadline, 'Both requests should wait on product locks.')
        await setTimeout(20)
      }
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
      await responses
    }
    assert.ok(responses)
    const results = await responses
    assert.deepEqual(results.map(({ statusCode }) => statusCode).sort(), [201, 409])
    assert.equal(results.find(({ statusCode }) => statusCode === 201)?.json().total_minor, 0)
    assert.equal(results.find(({ statusCode }) => statusCode === 409)?.json().availableQuantity, 0)
    const { rows: [reservation] } = await db.query(`
      SELECT count(*)::integer AS items, sum(reserved_quantity)::integer AS reserved
      FROM order_items WHERE product_id = $1
    `, [ties])
    assert.deepEqual(reservation, { items: 1, reserved: 1 })
  })
  const finn = 'finn.doyle@example.com'
  const pay = (orderId: number, idempotencyKey: string, outcome = 'succeeded', customerEmail = finn) =>
    app.inject({
      method: 'POST', url: `/orders/${orderId}/payment-attempts`, query: { customerEmail },
      payload: { idempotencyKey, outcome },
    })

  async function confirmationJobs(orderId: number) {
    return (await db.query('SELECT * FROM order_confirmation_jobs WHERE order_id = $1', [orderId])).rows
  }

  async function paymentState(orderId: number) {
    const { rows: [state] } = await db.query(`
      SELECT orders.status, payment_status, payment_deadline,
        completed_orders_count, abandoned_orders_count,
        (SELECT jsonb_agg(to_jsonb(item) ORDER BY product_id) FROM (
          SELECT order_items.*, stock_quantity
          FROM order_items JOIN products ON products.id = product_id WHERE order_id = orders.id
        ) AS item) AS items
      FROM orders JOIN customers ON customer_id = customers.id WHERE orders.id = $1
    `, [orderId])
    return state
  }

  async function waitForLocks(count: number, queryPattern = '%FOR UPDATE OF orders%') {
    const deadline = Date.now() + 5000
    while (true) {
      const { rows: [{ waiting }] } = await db.query<{ waiting: number }>(`
        SELECT count(*)::integer AS waiting FROM pg_stat_activity
        WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0
          AND query LIKE $2
      `, [schema, queryPattern])
      if (waiting === count) return
      assert.ok(Date.now() < deadline, 'Expected PostgreSQL queries to wait on a lock.')
      await setTimeout(20)
    }
  }

  await t.test('scopes payment to the customer and validates simulation outcomes', async () => {
    const foreign = await pay(finnOrderId, 'decline', 'declined', 'amelia.reed@example.com')
    const missing = await pay(2147483647, 'decline')
    assert.equal(foreign.statusCode, 404)
    assert.equal(missing.statusCode, 404)
    assert.deepEqual(foreign.json(), missing.json())
    assert.equal((await pay(finnOrderId, 'invalid', 'refunded')).statusCode, 400)
    assert.equal((await db.query('SELECT * FROM payment_attempts')).rowCount, 0)
  })

  await t.test('saves a decline, retries successfully, and replays stored attempts after payment and deadline', async () => {
    const before = await paymentState(finnOrderId)
    const declined = await pay(finnOrderId, 'decline', 'declined')
    assert.equal(declined.statusCode, 200, declined.body)
    const decline = declined.json().attempt
    assert.equal(decline.result, 'declined')
    assert.equal(decline.provider_reference, null)
    assert.deepEqual(await paymentState(finnOrderId), before)
    assert.deepEqual(await confirmationJobs(finnOrderId), [])

    const succeeded = await pay(finnOrderId, 'success')
    assert.equal(succeeded.statusCode, 200, succeeded.body)
    const { attempt, order } = succeeded.json()
    assert.equal(attempt.result, 'succeeded')
    assert.ok(attempt.provider_reference)
    assert.equal(order.status, 'paid')
    assert.equal(order.confirmation, null)
    const jobs = await confirmationJobs(finnOrderId)
    assert.equal(jobs.length, 1)
    assert.equal(jobs[0].status, 'pending')
    assert.equal(jobs[0].attempt_count, 0)
    assert.equal(jobs[0].recipient, finn)
    assert.equal(jobs[0].subject, `Order #${finnOrderId} confirmation`)
    assert.equal(jobs[0].message_body, [
      `Payment received for order #${finnOrderId}.`,
      '',
      'LED Desk Lamp × 5 at EUR 42.00 each (discount EUR 21.00, VAT EUR 43.47, total EUR 232.47)',
      '',
      'Subtotal: EUR 210.00',
      'Discount (WELCOME10): EUR 21.00',
      'VAT (23%): EUR 43.47',
      'Total: EUR 232.47',
    ].join('\n'))
    assert.equal(order.payment_status, 'paid')
    assert.equal(order.payment_deadline, declined.json().order.payment_deadline)
    assert.deepEqual(await paymentState(finnOrderId), {
      ...before,
      status: 'paid',
      payment_status: 'paid',
      completed_orders_count: before.completed_orders_count + 1,
      items: before.items.map((item: { reserved_quantity: number; stock_quantity: number }) => ({
        ...item,
        reserved_quantity: 0,
        consumed_quantity: item.reserved_quantity,
        stock_quantity: item.stock_quantity - item.reserved_quantity,
      })),
    })

    await db.query(`
      UPDATE orders SET created_at = statement_timestamp() - interval '11 minutes',
        payment_deadline = statement_timestamp() - interval '1 minute' WHERE id = $1
    `, [finnOrderId])
    const paidState = await paymentState(finnOrderId)
    const successReplay = await pay(finnOrderId, 'success')
    const declineReplay = await pay(finnOrderId, 'decline', 'declined')
    assert.equal(successReplay.statusCode, 200, successReplay.body)
    assert.deepEqual(successReplay.json().attempt, attempt)
    assert.equal(declineReplay.statusCode, 200, declineReplay.body)
    assert.deepEqual(declineReplay.json().attempt, decline)
    assert.equal(declineReplay.json().order.status, 'paid')
    const conflict = await pay(finnOrderId, 'decline')
    assert.equal(conflict.statusCode, 409, conflict.body)
    assert.match(conflict.json().message, /different outcome/)
    assert.equal((await pay(finnOrderId, 'another-success')).statusCode, 409)
    assert.equal((await db.query('SELECT * FROM payment_attempts WHERE order_id = $1', [finnOrderId])).rowCount, 2)
    assert.deepEqual(await paymentState(finnOrderId), paidState)
    assert.deepEqual(await confirmationJobs(finnOrderId), jobs)
  })

  await t.test('retries a temporary email failure and exposes a single saved message to the order owner', async () => {
    const path = `/orders/${finnOrderId}`
    const read = (customerEmail = finn) => app.inject({ method: 'GET', url: path, query: { customerEmail } })
    const before = await paymentState(finnOrderId)
    const originalAttempts = (await db.query('SELECT * FROM payment_attempts WHERE order_id = $1', [finnOrderId])).rows

    await deliverOrderConfirmations(db, 10, true)
    const [retry] = await confirmationJobs(finnOrderId)
    assert.equal(retry.status, 'pending')
    assert.equal(retry.attempt_count, 1)
    assert.equal(retry.delivered_at, null)
    assert.equal((await read()).json().confirmation, null)
    assert.deepEqual(await paymentState(finnOrderId), before)
    assert.deepEqual((await db.query('SELECT * FROM payment_attempts WHERE order_id = $1', [finnOrderId])).rows,
      originalAttempts)
    assert.equal(originalAttempts.find(({ idempotency_key }) => idempotency_key === 'success').result, 'succeeded')
    assert.equal(before.status, 'paid')
    assert.equal(before.payment_status, 'paid')
    assert.deepEqual(await claimOrderConfirmationJobs(db, 10), [])

    await db.query('UPDATE order_confirmation_jobs SET next_attempt_at = clock_timestamp() WHERE order_id = $1',
      [finnOrderId])
    await Promise.all([deliverOrderConfirmations(db, 10, true), deliverOrderConfirmations(db, 10, true)])
    const delivered = await confirmationJobs(finnOrderId)
    assert.equal(delivered.length, 1)
    assert.equal(delivered[0].status, 'delivered')
    assert.equal(delivered[0].attempt_count, 2)
    assert.equal(delivered[0].next_attempt_at, null)
    const detail = await read()
    assert.equal(detail.statusCode, 200, detail.body)
    const confirmation = detail.json().confirmation
    assert.deepEqual({ ...confirmation, delivered_at: new Date(confirmation.delivered_at) }, {
      recipient: retry.recipient,
      subject: retry.subject,
      message_body: retry.message_body,
      delivered_at: delivered[0].delivered_at,
    })
    assert.deepEqual((await read()).json().confirmation, confirmation)
    assert.equal((await read('amelia.reed@example.com')).statusCode, 404)
    assert.deepEqual((await pay(finnOrderId, 'success')).json().order.confirmation, confirmation)
    assert.deepEqual(await confirmationJobs(finnOrderId), delivered)
  })

  await t.test('checks the deadline after waiting on the order lock', async () => {
    const lock = await db.connect()
    let response: ReturnType<typeof pay>
    try {
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [ameliaOrderId])
      response = pay(ameliaOrderId, 'success', 'succeeded', 'amelia.reed@example.com')
      await waitForLocks(1)
      await lock.query(`
        UPDATE orders SET created_at = statement_timestamp() - interval '10 minutes',
          payment_deadline = statement_timestamp() WHERE id = $1
      `, [ameliaOrderId])
      await lock.query('COMMIT')
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
    }
    const blocked = await response
    assert.equal(blocked.statusCode, 409, blocked.body)
    assert.match(blocked.json().message, /deadline has passed/)
    assert.equal((await pay(ameliaOrderId, 'decline', 'declined', 'amelia.reed@example.com')).statusCode, 409)
    assert.equal((await db.query('SELECT * FROM payment_attempts WHERE order_id = $1', [ameliaOrderId])).rowCount, 0)
    assert.equal((await paymentState(ameliaOrderId)).status, 'pending_payment')
    assert.deepEqual(await confirmationJobs(ameliaOrderId), [])
  })

  await t.test('concurrent successes with different keys consume stock and increment the counter once', async () => {
    await db.query('UPDATE products SET stock_quantity = 3 WHERE id = $1', [lamp])
    const created = await post([{ productId: lamp, quantity: 5 }], undefined, finn)
    assert.equal(created.statusCode, 201, created.body)
    const { id } = created.json()
    const before = await paymentState(id)
    assert.equal(before.items[0].reserved_quantity, 3)
    const lock = await db.connect()
    let responses: Promise<Awaited<ReturnType<typeof pay>>[]>
    try {
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [id])
      responses = Promise.all([pay(id, 'success'), pay(id, 'other-success')])
      await waitForLocks(2)
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
    }
    const results = await responses
    assert.deepEqual(results.map(({ statusCode }) => statusCode).sort(), [200, 409])
    const after = await paymentState(id)
    assert.equal(after.status, 'paid')
    assert.equal(after.completed_orders_count, before.completed_orders_count + 1)
    assert.deepEqual(after.items, [{
      ...before.items[0], stock_quantity: 0, reserved_quantity: 0, consumed_quantity: 3, backordered_quantity: 2,
    }])
    assert.equal((await db.query('SELECT * FROM payment_attempts WHERE order_id = $1', [id])).rowCount, 1)
    assert.equal((await confirmationJobs(id)).length, 1)
  })

  async function setPaymentDeadline(orderId: number, offset: string) {
    await db.query(`
      UPDATE orders SET created_at = statement_timestamp() + $2::interval - interval '10 minutes',
        payment_deadline = statement_timestamp() + $2::interval WHERE id = $1
    `, [orderId, offset])
  }

  await t.test('expires overdue unpaid orders in bounded polls and makes released stock available', async () => {
    await db.query('UPDATE products SET stock_quantity = 1 WHERE id = $1', [lamp])
    const paidBefore = await paymentState(finnOrderId)
    const overdueBefore = await paymentState(ameliaOrderId)
    const created = await post([{ productId: lamp, quantity: 2 }], undefined, finn)
    assert.equal(created.statusCode, 201, created.body)
    const { id } = created.json()
    const before = await paymentState(id)
    assert.equal(before.items[0].reserved_quantity, 1)
    assert.equal(before.items[0].backordered_quantity, 1)

    assert.equal(await expireUnpaidOrders(db, 1), 1)
    assert.deepEqual(await paymentState(ameliaOrderId), {
      ...overdueBefore,
      status: 'expired',
      payment_status: 'expired',
      abandoned_orders_count: overdueBefore.abandoned_orders_count + 1,
      items: overdueBefore.items.map((item: object) => ({ ...item, reserved_quantity: 0 })),
    })
    assert.equal(await expireUnpaidOrders(db), 0)
    assert.deepEqual(await paymentState(finnOrderId), paidBefore)
    assert.deepEqual(await paymentState(id), before)

    const decline = await pay(id, 'decline', 'declined')
    assert.equal(decline.statusCode, 200, decline.body)
    await setPaymentDeadline(id, '-1 minute')
    const overdue = await paymentState(id)
    const results = await Promise.all([expireUnpaidOrders(db), expireUnpaidOrders(db)])
    assert.equal(results[0] + results[1], 1)
    assert.equal(await expireUnpaidOrders(db), 0)
    assert.deepEqual(await paymentState(id), {
      ...overdue,
      status: 'expired',
      payment_status: 'expired',
      abandoned_orders_count: overdue.abandoned_orders_count + 1,
      items: [{ ...overdue.items[0], reserved_quantity: 0 }],
    })

    const replay = await pay(id, 'decline', 'declined')
    assert.equal(replay.statusCode, 200, replay.body)
    assert.deepEqual(replay.json().attempt, decline.json().attempt)
    assert.equal(replay.json().order.status, 'expired')
    assert.equal((await pay(id, 'new-payment')).statusCode, 409)
    assert.deepEqual(await confirmationJobs(id), [])

    const list = await app.inject({ method: 'GET', url: '/orders', query: { customerEmail: finn } })
    assert.equal(list.statusCode, 200, list.body)
    const summary = list.json().orders.find((order: { id: number }) => order.id === id)
    assert.equal(summary.status, 'expired')
    assert.equal(summary.payment_status, 'expired')
    const detail = await app.inject({ method: 'GET', url: `/orders/${id}`, query: { customerEmail: finn } })
    assert.equal(detail.statusCode, 200, detail.body)
    assert.deepEqual(detail.json(), replay.json().order)

    const replacement = await post([{ productId: lamp, quantity: 1 }], undefined, finn)
    assert.equal(replacement.statusCode, 201, replacement.body)
    assert.equal(replacement.json().items[0].reserved_quantity, 1)
  })

  await t.test('a payment waiting on expiry fails after expiry commits', async () => {
    await db.query('UPDATE products SET stock_quantity = 2 WHERE id = $1', [lamp])
    const created = await post([{ productId: lamp, quantity: 1 }], undefined, finn)
    assert.equal(created.statusCode, 201, created.body)
    const { id } = created.json()
    await setPaymentDeadline(id, '-1 minute')
    const before = await paymentState(id)

    const lock = await db.connect()
    let expiry: ReturnType<typeof expireUnpaidOrders> | undefined
    let payment: ReturnType<typeof pay> | undefined
    try {
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM customers WHERE email = $1 FOR NO KEY UPDATE', [finn])
      expiry = expireUnpaidOrders(db)
      await waitForLocks(1, '%UPDATE customers SET abandoned_orders_count%')
      payment = pay(id, 'competing-payment')
      await waitForLocks(1)
      assert.equal(await expireUnpaidOrders(db), 0)
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
      await Promise.all([expiry, payment])
    }
    assert.equal(await expiry, 1)
    assert.equal((await payment)?.statusCode, 409)
    assert.equal((await db.query('SELECT * FROM payment_attempts WHERE order_id = $1', [id])).rowCount, 0)
    assert.deepEqual(await paymentState(id), {
      ...before,
      status: 'expired',
      payment_status: 'expired',
      abandoned_orders_count: before.abandoned_orders_count + 1,
      items: [{ ...before.items[0], reserved_quantity: 0 }],
    })
  })

  await t.test('expiry skips an overdue order locked by a payment that commits first', async () => {
    await db.query('UPDATE products SET stock_quantity = 2 WHERE id = $1', [lamp])
    const created = await post([{ productId: lamp, quantity: 1 }], undefined, finn)
    assert.equal(created.statusCode, 201, created.body)
    const { id } = created.json()
    const before = await paymentState(id)
    const lock = await db.connect()
    let payment: ReturnType<typeof pay> | undefined
    try {
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [lamp])
      await setPaymentDeadline(id, '4 seconds')
      payment = pay(id, 'competing-payment')
      await waitForLocks(1, '%FROM products%FOR UPDATE%')
      await db.query(`
        SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM payment_deadline - clock_timestamp())))
        FROM orders WHERE id = $1
      `, [id])
      assert.equal(await expireUnpaidOrders(db), 0)
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
      await payment
    }
    assert.equal((await payment)?.statusCode, 200)
    const paid = await paymentState(id)
    assert.equal(paid.status, 'paid')
    assert.equal(paid.payment_status, 'paid')
    assert.equal(paid.abandoned_orders_count, before.abandoned_orders_count)
    assert.equal(paid.completed_orders_count, before.completed_orders_count + 1)
    assert.equal(paid.items[0].stock_quantity, 1)
    assert.equal(paid.items[0].reserved_quantity, 0)
    assert.equal(paid.items[0].consumed_quantity, 1)
    assert.equal(await expireUnpaidOrders(db), 0)
    assert.deepEqual(await paymentState(id), paid)
  })

  await t.test('shares claims between workers, recovers an interrupted claim and caps attempts', async () => {
    const [first, second] = await Promise.all([
      claimOrderConfirmationJobs(db, 1),
      claimOrderConfirmationJobs(db, 1),
    ])
    assert.equal(first.length, 1)
    assert.equal(second.length, 1)
    const [interrupted] = first
    const [exhausted] = second
    assert.notEqual(interrupted.order_id, exhausted.order_id)
    assert.equal(interrupted.attempt_count, 1)
    assert.equal(exhausted.attempt_count, 1)
    assert.deepEqual(await claimOrderConfirmationJobs(db, 10), [])

    const timeoutClaim = (orderId: number) => db.query(
      'UPDATE order_confirmation_jobs SET next_attempt_at = clock_timestamp() WHERE order_id = $1', [orderId],
    )
    await timeoutClaim(interrupted.order_id)
    await deliverOrderConfirmations(db, 10, true)
    const recovered = await confirmationJobs(interrupted.order_id)
    assert.equal(recovered.length, 1)
    assert.equal(recovered[0].status, 'delivered')
    assert.equal(recovered[0].attempt_count, 2)

    for (const attempt of [2, 3]) {
      await timeoutClaim(exhausted.order_id)
      const [claimed] = await claimOrderConfirmationJobs(db, 1)
      assert.equal(claimed.order_id, exhausted.order_id)
      assert.equal(claimed.attempt_count, attempt)
    }
    await timeoutClaim(exhausted.order_id)
    assert.deepEqual(await claimOrderConfirmationJobs(db, 10), [])
    const [failed] = await confirmationJobs(exhausted.order_id)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.attempt_count, 3)
    assert.equal(failed.next_attempt_at, null)
    assert.equal(failed.delivered_at, null)
    assert.equal((await paymentState(exhausted.order_id)).status, 'paid')
    const detail = await app.inject({ method: 'GET', url: `/orders/${exhausted.order_id}`, query: { customerEmail: finn } })
    assert.equal(detail.statusCode, 200, detail.body)
    assert.equal(detail.json().confirmation, null)
  })

  const refund = (orderId: number, customerEmail = finn) =>
    app.inject({ method: 'POST', url: `/orders/${orderId}/refunds`, query: { customerEmail } })

  await t.test('records the full refund and returns the same refund on repeat and reopen', async () => {
    const path = `/orders/${finnOrderId}`
    const read = () => app.inject({ method: 'GET', url: path, query: { customerEmail: finn } })
    const before = await paymentState(finnOrderId)
    const originalOrder = (await read()).json()
    const originalJobs = await confirmationJobs(finnOrderId)
    const attempts = () => db.query('SELECT * FROM payment_attempts WHERE order_id = $1 ORDER BY id', [finnOrderId])
    const originalAttempts = (await attempts()).rows
    const originalPayment = originalAttempts.find((attempt) => attempt.result === 'succeeded')
    assert.ok(originalPayment)
    assert.equal(originalOrder.refund, null)
    assert.ok(originalOrder.confirmation)
    assert.equal((await refund(finnOrderId, 'amelia.reed@example.com')).statusCode, 404)
    const invalid = await app.inject({
      method: 'POST', url: `${path}/refunds`, query: { customerEmail: finn }, payload: { amount_minor: 1 },
    })
    assert.equal(invalid.statusCode, 400, invalid.body)
    assert.equal((await read()).json().refund, null)

    const result = await refund(finnOrderId)
    assert.equal(result.statusCode, 200, result.body)
    const saved = result.json()
    assert.equal(saved.order_id, finnOrderId)
    assert.equal(saved.payment_attempt_id, originalPayment.id)
    assert.equal(saved.amount_minor, originalOrder.total_minor)
    assert.equal(saved.currency, originalOrder.currency)
    assert.ok(saved.provider_reference)
    assert.ok(Number.isFinite(Date.parse(saved.created_at)))

    const { rows } = await db.query('SELECT * FROM refunds WHERE order_id = $1', [finnOrderId])
    assert.deepEqual(rows, [{ ...saved, amount_minor: String(saved.amount_minor), created_at: new Date(saved.created_at) }])
    const replay = await refund(finnOrderId)
    assert.equal(replay.statusCode, 200, replay.body)
    assert.deepEqual(replay.json(), saved)
    assert.equal((await refund(finnOrderId, 'amelia.reed@example.com')).statusCode, 404)
    assert.deepEqual((await read()).json(), {
      ...originalOrder, status: 'refunded', payment_status: 'refunded', refund: saved,
    })
    assert.deepEqual(await paymentState(finnOrderId), { ...before, status: 'refunded', payment_status: 'refunded' })
    assert.deepEqual((await attempts()).rows, originalAttempts)
    assert.deepEqual(await confirmationJobs(finnOrderId), originalJobs)
  })

  await t.test('concurrent requests waiting on the same order return one stored refund', async () => {
    const created = await post([{ productId: lamp, quantity: 1 }], undefined, finn)
    assert.equal(created.statusCode, 201, created.body)
    const { id } = created.json()
    const paid = await pay(id, 'refund-concurrency')
    assert.equal(paid.statusCode, 200, paid.body)

    const lock = await db.connect()
    let responses: Promise<Awaited<ReturnType<typeof refund>>[]> | undefined
    try {
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [id])
      responses = Promise.all([refund(id), refund(id)])
      await waitForLocks(2)
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
      await responses
    }
    assert.ok(responses)
    const [first, second] = await responses
    assert.equal(first.statusCode, 200, first.body)
    assert.equal(second.statusCode, 200, second.body)
    assert.deepEqual(first.json(), second.json())
    const { rowCount } = await db.query('SELECT 1 FROM refunds WHERE order_id = $1', [id])
    assert.equal(rowCount, 1)
  })

  await t.test('rejects unpaid and expired orders without recording a refund', async () => {
    const created = await post([{ productId: lamp, quantity: 1 }], undefined, finn)
    assert.equal(created.statusCode, 201, created.body)
    const { id } = created.json()
    const unpaid = await paymentState(id)
    assert.equal((await refund(id)).statusCode, 409)
    assert.deepEqual(await paymentState(id), unpaid)

    await setPaymentDeadline(id, '-1 minute')
    await expireUnpaidOrders(db)
    const expired = await paymentState(id)
    assert.equal(expired.status, 'expired')
    assert.equal((await refund(id)).statusCode, 409)
    assert.deepEqual(await paymentState(id), expired)
    assert.equal((await db.query('SELECT 1 FROM refunds WHERE order_id = $1', [id])).rowCount, 0)
  })
})
