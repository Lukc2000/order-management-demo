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
