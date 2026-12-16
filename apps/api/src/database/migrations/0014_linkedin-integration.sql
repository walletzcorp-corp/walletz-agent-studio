-- Migration: 0014_linkedin-integration
-- Creates linkedin_accounts and linkedin_lead_gen_submissions tables.
-- Uses DO blocks for enum types to be idempotent (safe to re-run).

DO $$ BEGIN
  CREATE TYPE "public"."linkedin_account_type" AS ENUM('member', 'organization');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

DO $$ BEGIN
  CREATE TYPE "public"."linkedin_status" AS ENUM('pending', 'connected', 'disconnected', 'error', 'token_expired');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "linkedin_accounts" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "account_type" "linkedin_account_type" NOT NULL,
  "account_id" text NOT NULL,
  "account_name" text,
  "vanity_name" text,
  "encrypted_access_token" text NOT NULL,
  "encrypted_refresh_token" text,
  "status" "linkedin_status" NOT NULL DEFAULT 'pending',
  "permissions" jsonb NOT NULL DEFAULT '[]',
  "agent_id" text REFERENCES "agents"("id"),
  "expires_at" timestamp with time zone,
  "refresh_expires_at" timestamp with time zone,
  "last_webhook_at" timestamp with time zone,
  "metadata" jsonb NOT NULL DEFAULT '{}',
  "connected_by_user_id" text REFERENCES "users"("id"),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "deleted_at" timestamp with time zone
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "linkedin_accounts_tenant_idx"
  ON "linkedin_accounts" ("tenant_id");--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "linkedin_accounts_tenant_type_idx"
  ON "linkedin_accounts" ("tenant_id", "account_type");--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "linkedin_accounts_tenant_type_account_idx"
  ON "linkedin_accounts" ("tenant_id", "account_type", "account_id")
  WHERE "deleted_at" IS NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "linkedin_accounts_status_idx"
  ON "linkedin_accounts" ("status");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "linkedin_lead_gen_submissions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "linkedin_account_id" text REFERENCES "linkedin_accounts"("id"),
  "form_id" text NOT NULL,
  "submission_id" text NOT NULL,
  "lead_data" jsonb NOT NULL DEFAULT '{}',
  "processed_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "linkedin_lead_gen_tenant_idx"
  ON "linkedin_lead_gen_submissions" ("tenant_id");--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "linkedin_lead_gen_submission_uniq"
  ON "linkedin_lead_gen_submissions" ("submission_id");--> statement-breakpoint
