-- Vertical templates: marketplace of specialized AI agent templates
CREATE TABLE IF NOT EXISTS "vertical_templates" (
  "id" text PRIMARY KEY NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "category" text NOT NULL,
  "description" text NOT NULL,
  "icon" text NOT NULL DEFAULT '🤖',
  "version" text NOT NULL DEFAULT '1',
  "default_personality" jsonb NOT NULL DEFAULT '{}',
  "default_system_instructions" text,
  "default_capabilities" jsonb NOT NULL DEFAULT '[]',
  "default_escalation_rules" jsonb NOT NULL DEFAULT '{}',
  "guardrails" jsonb NOT NULL DEFAULT '[]',
  "onboarding_questions" jsonb NOT NULL DEFAULT '[]',
  "suggested_integrations" jsonb NOT NULL DEFAULT '[]',
  "compliance_rules" jsonb NOT NULL DEFAULT '[]',
  "active" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "vertical_templates_slug_version_idx" ON "vertical_templates" ("slug","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vertical_templates_category_idx" ON "vertical_templates" ("category");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vertical_templates_active_idx" ON "vertical_templates" ("active");--> statement-breakpoint

-- Link agents to their vertical template
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "vertical_template_slug" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "vertical_template_version" text;--> statement-breakpoint
