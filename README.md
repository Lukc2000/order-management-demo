# Order Management Demo

An order management application built with Fastify, React, and TypeScript.

## Run with Docker Compose

From the repository root, build and start the API, frontend, and PostgreSQL:

```sh
docker compose up --build
```

In a second terminal, check the API response, the frontend HTTP status, and
the PostgreSQL health status:

```sh
curl -fsS http://127.0.0.1:3000/health
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5173/
docker compose ps postgres
```

Expect `{"status":"ok"}`, HTTP `200`, and `healthy`, respectively. Open the
frontend at http://127.0.0.1:5173.

Run `docker compose down` from the repository root to stop the stack and keep
the PostgreSQL data volume.

## Migrate and seed the database

From the repository root, run these commands to build the backend image, apply
the schema, and load the fictional demo data.

```sh
docker compose build api
docker compose run --rm api npm run db:migrate -w backend
docker compose run --rm api npm run db:seed -w backend
```

Compose starts PostgreSQL and waits for it to be healthy before running the
commands. The backend connects through `DATABASE_URL` on the Compose network.

The migration runner applies SQL files in filename order and records them in
`schema_migrations` in the same transaction. Keep applied files intact and add
new numbered files for future schema changes. The seed can be run again safely.
It keeps existing rows, including current stock quantities and customer counters.

## Local development

Use Node.js 22.12 or later within Node 22, or Node.js 24.

```sh
npm ci
npm run dev:api
```

In a second terminal at the repository root:

```sh
npm run dev:web
```

The Vite development server prints the frontend URL. The API health endpoint is
at http://127.0.0.1:3000/health.

```sh
npm run typecheck
npm run build
```

## Create an order

Set `DATABASE_URL` for the API and apply the database migrations. Send a
`POST /orders` request with the customer email, product IDs, quantities, and
an optional global coupon code.

```json
{
  "customerEmail": "amelia.reed@example.com",
  "items": [{ "productId": 1, "quantity": 2 }],
  "couponCode": "WELCOME10"
}
```

The API combines duplicate product lines. HTTP 201 returns the saved order and
its items, including `pending_payment` order status, `pending` payment status,
and a payment deadline 10 minutes after creation. The order and its items store
their pricing in integer minor units. Each item's discount is rounded to the
nearest minor unit, with halves rounded up. VAT is calculated on the discounted
line amount and rounded the same way. The order sums the rounded line amounts.

The customer's country and currency determine the VAT rate and which stored
unit price is used. Standard VAT is 20% for Great Britain and 23% for Ireland.
[GOV.UK VAT rates](https://www.gov.uk/vat-rates) ·
[Irish Revenue current VAT rates](https://www.revenue.ie/en/vat/vat-rates/search-vat-rates/current-vat-rates.aspx)

HTTP 400 covers invalid input, unavailable currency prices, and invalid or
inapplicable coupons. Unknown customers or products return HTTP 404. When
backorders are disabled and stock is insufficient, HTTP 409 includes
`productId` and `availableQuantity`. Otherwise the item records how many units
are reserved and how many are backordered. Stock quantity stays unchanged at
creation. Reservations remain active until released or consumed in a later step.

## Test order creation

Run `npm test` for the unit tests. Set `TEST_DATABASE_URL` to also run the
PostgreSQL integration tests. Use an isolated test database whose user can create
schemas. The suite applies the migrations and seed to a temporary schema and
drops that schema after testing.

For example, start a disposable PostgreSQL 17 container and wait for it to be ready.

```sh
docker run --rm -d --name order-management-test \
  -e POSTGRES_DB=orders_test -e POSTGRES_USER=demo -e POSTGRES_PASSWORD=demo \
  -p 127.0.0.1:55432:5432 postgres:17
docker exec order-management-test pg_isready -h 127.0.0.1 -U demo -d orders_test
TEST_DATABASE_URL=postgresql://demo:demo@127.0.0.1:55432/orders_test npm test
docker stop order-management-test
```
