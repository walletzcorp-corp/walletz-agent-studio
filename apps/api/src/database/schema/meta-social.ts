import {
  pgTable,
  text,
  timestamp,
  boolean,
  jsonb,
  pgEnum,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createId } from '../utils/id';
import { tenants } from './tenants';
import { agents } from './agents';
import { users } from './users';

export const metaSocialChannelEnum = pgEnum('meta_social_channel', [
  'instagram',
  'facebook',
]);

export const metaSocialStatusEnum = pgEnum('meta_social_status', [
  'pending',
  'connected',
  'disconnected',
  'error',
  'token_expired',
]);

/**
 * Instagram Business Account or Facebook Page connected to a tenant.
 * Both share the Meta Graph API — tokens are long-lived Page Access Tokens
 * obtained via Facebook Login OAuth flow.
 *
 * NEVER expose encrypted_access_token or verify_token in API responses.
 */
export const metaSocialAccounts = pgTable(
  'meta_social_accounts',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id),
    /** 'instagram' | 'facebook' */
    channel: metaSocialChannelEnum('channel').notNull(),
    /**
     * Instagram: Instagram Business Account ID (from /me/accounts → instagram_business_account.id).
     * Facebook: Page ID.
     */
    accountId: text('account_id').notNull(),
    /** Display name: Instagram username or Facebook Page name. */
    accountName: text('account_name'),
    /** Instagram username without @ (optional — available from API). */
    username: text('username'),
    /**
     * Long-lived Page Access Token, AES-256 encrypted (EncryptionService).
     * NEVER log or expose in API responses.
     */
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    /** Meta App ID used to obtain this token. */
    appId: text('app_id').notNull(),
    /** Random token used to verify Meta webhook challenges — stored encrypted. */
    encryptedVerifyToken: text('encrypted_verify_token').notNull(),
    /** Whether the Meta webhook subscription is active for this account. */
    webhookSubscribed: boolean('webhook_subscribed').notNull().default(false),
    status: metaSocialStatusEnum('status').notNull().default('pending'),
    /** Permissions granted by the user during OAuth. */
    permissions: jsonb('permissions').notNull().default([]),
    /** Agent that responds on this channel. null = use tenant's default published agent. */
    agentId: text('agent_id').references(() => agents.id),
    /** ISO 8601 expiry of the access token. null = non-expiring system user token. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastWebhookAt: timestamp('last_webhook_at', { withTimezone: true }),
    metadata: jsonb('metadata').notNull().default({}),
    connectedByUserId: text('connected_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    tenantIdx: index('meta_social_accounts_tenant_idx').on(table.tenantId),
    tenantChannelIdx: index('meta_social_accounts_tenant_channel_idx').on(
      table.tenantId,
      table.channel,
    ),
    // One account ID per channel per tenant (prevents double-connecting the same IG/FB account).
    tenantChannelAccountIdx: uniqueIndex('meta_social_accounts_tenant_channel_account_idx').on(
      table.tenantId,
      table.channel,
      table.accountId,
    ),
    statusIdx: index('meta_social_accounts_status_idx').on(table.status),
  }),
);

export type MetaSocialAccount = typeof metaSocialAccounts.$inferSelect;
export type NewMetaSocialAccount = typeof metaSocialAccounts.$inferInsert;
