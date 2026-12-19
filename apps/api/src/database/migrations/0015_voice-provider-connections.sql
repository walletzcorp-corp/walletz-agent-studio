-- Migration: 0015_voice-provider-connections (aditiva e idempotente)
-- Rollback: DROP TABLE "voice_provider_connections"; DROP TYPE "voice_connection_status";

DO $$ BEGIN
  CREATE TYPE "public"."voice_connection_status" AS ENUM('connected', 'invalid_credential', 'insufficient_permission', 'unavailable', 'limit_reached');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "voice_provider_connections" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "provider" text NOT NULL DEFAULT 'vapi',
  "encrypted_api_key" text NOT NULL,
  "key_last4" text NOT NULL,
  "status" "voice_connection_status" NOT NULL,
  "last_validated_at" timestamp with time zone,
  "last_error" text,
  "last_error_at" timestamp with time zone,
  "created_by_user_id" text REFERENCES "users"("id"),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "deleted_at" timestamp with time zone
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "voice_provider_connections_tenant_idx"
  ON "voice_provider_connections" ("tenant_id") WHERE "deleted_at" IS NULL;
