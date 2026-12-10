# Order Management Demo

An order management application built with Fastify, React, and TypeScript.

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
