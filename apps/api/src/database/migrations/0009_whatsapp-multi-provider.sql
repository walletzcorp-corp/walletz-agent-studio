-- Add provider column to whatsapp_accounts
ALTER TABLE "whatsapp_accounts" ADD COLUMN IF NOT EXISTS "provider" text NOT NULL DEFAULT 'meta_cloud';--> statement-breakpoint

-- Encrypted WA Web session auth state (Baileys)
ALTER TABLE "whatsapp_accounts" ADD COLUMN IF NOT EXISTS "encrypted_session_data" text;--> statement-breakpoint

-- Make Meta-specific fields nullable for non-Meta providers
ALTER TABLE "whatsapp_accounts" ALTER COLUMN "phone_number_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_accounts" ALTER COLUMN "waba_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_accounts" ALTER COLUMN "access_token" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_accounts" ALTER COLUMN "verify_token" DROP NOT NULL;--> statement-breakpoint

-- Extend status enum with multi-provider statuses
ALTER TYPE "public"."wa_account_status" ADD VALUE IF NOT EXISTS 'waiting_qr';--> statement-breakpoint
ALTER TYPE "public"."wa_account_status" ADD VALUE IF NOT EXISTS 'reconnecting';--> statement-breakpoint

-- Index for provider-based queries
CREATE INDEX IF NOT EXISTS "whatsapp_accounts_provider_idx" ON "whatsapp_accounts" ("provider");--> statement-breakpoint
