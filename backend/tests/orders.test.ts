import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'
import test from 'node:test'
import { Pool } from 'pg'
import { buildApp } from '../src/app.js'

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
    'migrations/003_snapshot_order_item_names.sql', 'seed.sql']) {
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
})
