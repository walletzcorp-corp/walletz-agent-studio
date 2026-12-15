import {
  pgTable,
  text,
  timestamp,
  jsonb,
  pgEnum,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createId } from '../utils/id';
import { tenants } from './tenants';
import { agents } from './agents';
import { users } from './users';

export const linkedinAccountTypeEnum = pgEnum('linkedin_account_type', [
  'member',
  'organization',
]);

export const linkedinStatusEnum = pgEnum('linkedin_status', [
  'pending',
  'connected',
  'disconnected',
  'error',
  'token_expired',
]);

/**
 * LinkedIn member or organization page connected to a tenant.
 * Tokens are stored encrypted (AES-256 via EncryptionService).
 * Access tokens expire in 60 days; refresh tokens in 365 days.
 *
 * NEVER expose encrypted_access_token or encrypted_refresh_token in API responses.
 */
export const linkedinAccounts = pgTable(
  'linkedin_accounts',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id),
    /** 'member' = individual LinkedIn profile, 'organization' = company page */
    accountType: linkedinAccountTypeEnum('account_type').notNull(),
    /** LinkedIn member ID (for members) or organization ID (for pages). */
    accountId: text('account_id').notNull(),
    /** Display name: full name for members, company name for organizations. */
    accountName: text('account_name'),
    /** LinkedIn public profile slug (vanity URL). */
    vanityName: text('vanity_name'),
    /**
     * LinkedIn OAuth access token, AES-256 encrypted.
     * Expires in ~60 days. NEVER log or expose.
     */
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    /**
     * LinkedIn OAuth refresh token, AES-256 encrypted.
     * Expires in ~365 days. NEVER log or expose.
     */
    encryptedRefreshToken: text('encrypted_refresh_token'),
    status: linkedinStatusEnum('status').notNull().default('pending'),
    /** OAuth scopes granted by the user. */
    permissions: jsonb('permissions').notNull().default([]),
    /** Agent that responds/posts on this channel. null = use tenant's default published agent. */
    agentId: text('agent_id').references(() => agents.id),
    /** ISO 8601 expiry of the access token (60 days from issue). */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    /** ISO 8601 expiry of the refresh token (365 days from issue). */
    refreshExpiresAt: timestamp('refresh_expires_at', { withTimezone: true }),
    lastWebhookAt: timestamp('last_webhook_at', { withTimezone: true }),
    metadata: jsonb('metadata').notNull().default({}),
    connectedByUserId: text('connected_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    tenantIdx: index('linkedin_accounts_tenant_idx').on(table.tenantId),
    tenantTypeIdx: index('linkedin_accounts_tenant_type_idx').on(table.tenantId, table.accountType),
    // One account ID per type per tenant
    tenantTypeAccountIdx: uniqueIndex('linkedin_accounts_tenant_type_account_idx').on(
      table.tenantId,
      table.accountType,
      table.accountId,
    ),
    statusIdx: index('linkedin_accounts_status_idx').on(table.status),
  }),
);

/**
 * Lead Gen Form submissions received via LinkedIn webhook.
 * Requires LinkedIn Marketing Developer Platform (MDP) access with r_ads_leadgen_forms scope.
 */
export const linkedinLeadGenSubmissions = pgTable(
  'linkedin_lead_gen_submissions',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id),
    linkedinAccountId: text('linkedin_account_id').references(() => linkedinAccounts.id),
    /** LinkedIn Lead Gen Form ID */
    formId: text('form_id').notNull(),
    /** LinkedIn submission ID (idempotency key) */
    submissionId: text('submission_id').notNull(),
    /** Raw form field responses (name, email, company, etc.) */
    leadData: jsonb('lead_data').notNull().default({}),
    /** When this submission was forwarded to the agent/CRM */
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantIdx: index('linkedin_lead_gen_tenant_idx').on(table.tenantId),
    submissionUniq: uniqueIndex('linkedin_lead_gen_submission_uniq').on(table.submissionId),
  }),
);

export type LinkedinAccount = typeof linkedinAccounts.$inferSelect;
export type NewLinkedinAccount = typeof linkedinAccounts.$inferInsert;
export type LinkedinLeadGenSubmission = typeof linkedinLeadGenSubmissions.$inferSelect;
