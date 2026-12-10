import type { Config } from 'drizzle-kit';
import { config } from 'dotenv';
import { resolve } from 'path';

// Load .env.local first (highest priority), then .env from api dir, then root .env
config({ path: resolve(__dirname, '.env.local'), override: false });
config({ path: resolve(__dirname, '.env'), override: false });
config({ path: resolve(__dirname, '../../.env.local'), override: false });

export default {
  schema: './src/database/schema/index.ts',
  out: './src/database/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env['DATABASE_URL'] ?? 'postgresql://walletz:walletz_dev_password@localhost:5432/walletz_dev',
  },
  verbose: true,
  strict: true,
} satisfies Config;
