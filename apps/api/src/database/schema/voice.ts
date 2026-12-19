import { pgTable, text, timestamp, pgEnum, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createId } from '../utils/id';
import { tenants } from './tenants';
import { users } from './users';

export const voiceConnectionStatusEnum = pgEnum('voice_connection_status', [
  'connected',
  'invalid_credential',
  'insufficient_permission',
  'unavailable',
  'limit_reached',
]);

/** Conta do provedor de telefonia do próprio cliente (uma ativa por organização). */
export const voiceProviderConnections = pgTable(
  'voice_provider_connections',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id),
    provider: text('provider').notNull().default('vapi'),
    /** AES-256-GCM (EncryptionService). Nunca sai da API em claro. */
    encryptedApiKey: text('encrypted_api_key').notNull(),
    keyLast4: text('key_last4').notNull(),
    status: voiceConnectionStatusEnum('status').notNull(),
    lastValidatedAt: timestamp('last_validated_at', { withTimezone: true }),
    lastError: text('last_error'),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    oneActivePerTenant: uniqueIndex('voice_provider_connections_tenant_idx')
      .on(table.tenantId)
      .where(sql`${table.deletedAt} IS NULL`),
  }),
);

export type VoiceProviderConnection = typeof voiceProviderConnections.$inferSelect;
export type VoiceConnectionStatus = (typeof voiceConnectionStatusEnum.enumValues)[number];
