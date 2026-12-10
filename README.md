# Order Management Demo

## Quick start

Run these commands from the repository root with Docker running and the
Docker Compose plugin installed.

```sh
docker compose build api
docker compose run --rm api npm run db:migrate -w backend
docker compose run --rm api npm run db:seed -w backend
docker compose up -d --build
```

Compose starts PostgreSQL and waits for it to be healthy before running the
migration. The API and worker start after the schema and seed are in place.
Open the storefront at [http://127.0.0.1:5173](http://127.0.0.1:5173).
Check that the API responds with `{"status":"ok"}`.
[API health check](http://127.0.0.1:3000/health)
Run `docker compose down` to stop the stack and retain the PostgreSQL volume.

## Demo walkthrough

1. Select **Amelia Reed · GBP** (`amelia.reed@example.com`) or **Finn Doyle · EUR**
   (`finn.doyle@example.com`). Add an **Oak Writing Desk** and an **LED Desk Lamp**.
   The desk has eight units on a fresh seed. The lamp starts with zero units
   and accepts backorders. **Cable Ties** are free in GBP, unavailable in EUR,
   and out of stock in both.
2. Open **Cart**, enter `WELCOME10` for 10% off both items, and choose
   **Place order**. With one of each for Amelia, the subtotal is £184.00,
   the discount is £18.40, VAT is £33.12, and the total is £198.72.
   Try `FURNITURE15` for 15% off the desk or `ELECTRONICS20` for 20% off
   the lamp on a separate order. `SPRING5` is an expired coupon for testing
   checkout errors.
3. Choose **Simulate declined payment**. The order remains pending and can be
   retried before its deadline. Choose **Simulate successful payment**.
4. After the worker has polled (normally within five seconds), open **Orders**
   and reopen the paid order. **Confirmation email** shows the simulated
   delivery. Below the order breakdown, choose **Request full refund** and
   **Confirm full refund**. The order shows the full amount and refund reference.
5. For expiry, place a separate desk order and leave it unpaid for ten minutes.
   The deadline prevents payment, and the next worker poll marks the order
   expired and releases its reservation. Reopen the order to see **Expired**
   and return to **Catalog** to see the restored availability.

### Email retry and worker restart

Enable a temporary failure on the first attempt for each new confirmation job:

```sh
EMAIL_SIMULATOR_FAIL_FIRST_ATTEMPT=1 docker compose up -d worker
```

Pay for a new order. After the first worker poll, run the query below. A pending
row with `attempt_count = 1` shows the failed first delivery. Restart the
worker before the retry is due. PostgreSQL retains the job and the worker
retries it about 15 seconds after the failure, plus polling time.

```sh
docker compose exec -T postgres psql -U demo -d order_management -c \
  'SELECT order_id, status, attempt_count, next_attempt_at, delivered_at FROM order_confirmation_jobs ORDER BY order_id DESC LIMIT 1;'
docker compose restart worker
```

Run the query again after the retry. Expect `delivered` with
`attempt_count = 2`. Reopen the order to see the confirmation.
Run `EMAIL_SIMULATOR_FAIL_FIRST_ATTEMPT=0 docker compose up -d worker` to restore
the default.

## Local development and tests

Use Node.js 22.12 or later within Node 22, or Node.js 24, npm, and PostgreSQL 17.
Create a local database and user, then set `DATABASE_URL` where you run the API,
worker, migrations, and seed. The URL below assumes the example credentials
and database already exist on a PostgreSQL server listening on port 5432.

```sh
export DATABASE_URL=postgresql://demo:demo@127.0.0.1:5432/order_management
npm ci
npm run build
npm run db:migrate -w backend
npm run db:seed -w backend
npm run dev:api
```

In separate terminals at the repository root, run `npm run dev:web` and
`npm run start:worker -w backend`. Export the same `DATABASE_URL` in the
worker terminal. Vite prints its browser URL and proxies API requests to port
3000 by default. Migrations run in filename order and record the applied files.
The seed can be rerun and preserves existing rows, including current stock.

Run the full suite with `TEST_DATABASE_URL` pointing to an isolated test
database. Its user must be able to create schemas. The suite applies migrations
and seed in a temporary schema and drops that schema after testing.

```sh
docker run --rm -d --name order-management-test \
  -e POSTGRES_DB=orders_test -e POSTGRES_USER=demo -e POSTGRES_PASSWORD=demo \
  -p 127.0.0.1:55432:5432 postgres:17
until docker exec order-management-test pg_isready -h 127.0.0.1 -U demo -d orders_test
do
  sleep 1
done
TEST_DATABASE_URL=postgresql://demo:demo@127.0.0.1:55432/orders_test npm test
docker stop order-management-test
npm run typecheck
npm run build
docker compose config
git diff --check
```

## Proposed production architecture

```mermaid
flowchart LR
    Customer --> Web["React storefront on CDN"]
    Web --> API["Fastify API with customer access checks"]
    API --> Identity["Identity provider"]
    API --> DB[(Managed PostgreSQL)]
    API --> Payments["Payment provider"]
    Payments -->|Signed webhooks| API
    Worker["Expiry and confirmation worker"] --> DB
    Worker --> Email["Email provider"]
    API --> Monitoring
    Worker --> Monitoring
```

Locally, Compose runs the Vite storefront, Fastify API, polling worker, and
PostgreSQL. Customer selection uses fictional email addresses. Payments, refunds,
and email delivery are simulated, and delivered messages are stored in the
database for inspection. Production needs customer authentication and per-order
authorisation, real provider integrations with authenticated webhooks and
reconciliation, managed secrets, and monitoring for API errors, expiring orders,
and stuck or failed jobs.

## Implementation decisions and limitations

- React and Vite keep the storefront small. Fastify serves the TypeScript API,
  and PostgreSQL handles transactions, constraints, and durable worker jobs.
- A customer's delivery country and currency select the stored GBP or EUR
  price and standard VAT rate. The demo applies 20% for Great Britain and 23%
  for Ireland. Prices are stored as integer minor units. The API rounds line
  discounts and VAT to the nearest minor unit, with halves rounded up, and
  applies VAT after discount. Each order accepts one global or category coupon.
  [GOV.UK VAT rates](https://www.gov.uk/vat-rates) ·
  [Irish Revenue current VAT rates](https://www.revenue.ie/en/vat/vat-rates/search-vat-rates/current-vat-rates.aspx)
- Checkout locks product rows in a consistent order while checking stock and
  creating reservations, so concurrent checkouts cannot reserve the same
  units. Payment consumes reserved stock and records backorders separately.
- Payment attempts use an idempotency key scoped to the order. Repeating the
  same attempt returns the stored result. Payment and expiry lock the order
  row, and payment also checks the deadline before accepting an attempt.
- The worker polls every five seconds. Expiry releases reservations, and
  confirmation jobs are saved in the successful payment transaction. Workers
  claim due jobs with `FOR UPDATE SKIP LOCKED` and a persisted retry time so jobs
  can resume after a restart. Jobs stop after three delivery attempts.
- A full refund uses the original successful payment and saved order total.
  The order lock and one refund record per order make repeat requests safe.
  Refunds do not restock products. The demo has no partial refunds,
  shipping workflow, or backorder fulfilment. Reopen an order to see worker
  updates. The in-memory cart clears on page reload or customer change.

## AI-assisted development

I organised the work into small changes that I could review and commit
separately. I chose a single repository for the application and its local
Docker setup, defined the stock and coupon rules, and reviewed the
storefront locally as the checkout flow took shape. I used AI to explore
implementation options, make code changes within each step, and check
behaviour that is difficult to verify manually.

For example, I questioned the initial stock proposal and specified what
should happen when a customer requests five units and only three are in
stock. If the product allows backorders, the order reserves three units
and records two for later fulfilment. I also decided that discount codes
should be reusable across customers and that category restrictions should
apply at item level.

Two examples of how I used AI, paraphrased from the development sessions:

- “Given those stock rules, how should order creation handle two customers
  trying to reserve the same last unit? Add a PostgreSQL test that checks
  the final reservation as well as both API responses.”
- “Test the exact committed version from a clean clone. Follow the README
  as written and tell me where the setup breaks.” That check revealed
  that the worker could start before its tables existed. The final setup
  instructions apply migrations before starting the full stack.

I kept staging, commits, and pushes under my control so I could review
the changes at each step.
