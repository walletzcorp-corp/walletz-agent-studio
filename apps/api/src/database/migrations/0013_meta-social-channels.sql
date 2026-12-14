-- Migration: 0013_meta-social-channels
-- Creates meta_social_accounts table for Instagram and Facebook Messenger integrations.
-- Tokens are stored encrypted (AES-256 via EncryptionService). Never store plaintext tokens.

CREATE TYPE "public"."meta_social_channel" AS ENUM('instagram', 'facebook');--> statement-breakpoint
CREATE TYPE "public"."meta_social_status" AS ENUM('pending', 'connected', 'disconnected', 'error', 'token_expired');--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "meta_social_accounts" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "channel" "meta_social_channel" NOT NULL,
  "account_id" text NOT NULL,
  "account_name" text,
  "username" text,
  "encrypted_access_token" text NOT NULL,
  "app_id" text NOT NULL,
  "encrypted_verify_token" text NOT NULL,
  "webhook_subscribed" boolean NOT NULL DEFAULT false,
  "status" "meta_social_status" NOT NULL DEFAULT 'pending',
  "permissions" jsonb NOT NULL DEFAULT '[]',
  "agent_id" text REFERENCES "agents"("id"),
  "expires_at" timestamp with time zone,
  "last_webhook_at" timestamp with time zone,
  "metadata" jsonb NOT NULL DEFAULT '{}',
  "connected_by_user_id" text REFERENCES "users"("id"),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "deleted_at" timestamp with time zone
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "meta_social_accounts_tenant_idx"
  ON "meta_social_accounts" ("tenant_id");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "meta_social_accounts_tenant_channel_idx"
  ON "meta_social_accounts" ("tenant_id", "channel");--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "meta_social_accounts_tenant_channel_account_idx"
  ON "meta_social_accounts" ("tenant_id", "channel", "account_id")
  WHERE "deleted_at" IS NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "meta_social_accounts_status_idx"
  ON "meta_social_accounts" ("status");--> statement-breakpoint
