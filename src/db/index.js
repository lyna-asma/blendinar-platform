// Load environment variables from a .env file (if present).
import 'dotenv/config';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

// Pull in all the table definitions we wrote in schema.js.
import * as schema from './schema.js';

// Grab the Pool class – it manages a pool of reusable DB connections.
const { Pool } = pg;

// Create a pool of connections.
// If DATABASE_URL is set we use it, otherwise we fall back to a local dev DB.
export const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    'postgres://postgres:postgres@localhost:5432/wallet_db',
});

// Wrap the pool with Drizzle so we can write type‑safe queries.
// "schema" tells Drizzle what tables exist.
export const db = drizzle(pool, { schema });

