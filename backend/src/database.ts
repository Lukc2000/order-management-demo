import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'

const databaseDirectory = new URL('../db/', import.meta.url)

async function migrate(client: Client): Promise<string[]> {
  const migrationsDirectory = new URL('migrations/', databaseDirectory)
  const filenames = (await readdir(migrationsDirectory))
    .filter((filename) => filename.endsWith('.sql'))
    .sort()

  await client.query("SELECT pg_advisory_xact_lock(hashtext('order_management_demo_migrations'))")
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)

  const { rows } = await client.query<{ filename: string }>('SELECT filename FROM schema_migrations')
  const applied = new Set(rows.map(({ filename }) => filename))
  const messages = []

  for (const filename of filenames) {
    if (applied.has(filename)) {
      messages.push(`Skipped ${filename} (already applied).`)
      continue
    }

    await client.query(await readFile(new URL(filename, migrationsDirectory), 'utf8'))
    await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [filename])
    messages.push(`Applied ${filename}.`)
  }

  return messages
}

async function main(): Promise<void> {
  const command = process.argv[2]
  if (command !== 'migrate' && command !== 'seed') {
    throw new Error('Expected the migrate or seed command.')
  }

  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL is required.')
  }

  const client = new Client({ connectionString })
  try {
    await client.connect()
    await client.query('BEGIN')

    let messages
    if (command === 'migrate') {
      messages = await migrate(client)
    } else {
      await client.query(await readFile(new URL('seed.sql', databaseDirectory), 'utf8'))
      messages = ['Demo seed completed.']
    }

    await client.query('COMMIT')
    messages.forEach((message) => console.log(message))
  } finally {
    // Closing the connection rolls back any open transaction after a failure.
    await client.end()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
