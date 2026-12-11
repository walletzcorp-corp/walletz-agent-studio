-- Lab sessions: persisted chat history for the agent laboratory
-- Each session belongs to a tenant/user/agent and stores messages as JSONB.

CREATE TABLE IF NOT EXISTS "lab_sessions" (
  "id"         text PRIMARY KEY NOT NULL,
  "tenant_id"  text NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "user_id"    text NOT NULL REFERENCES "users"("id"),
  "agent_id"   text           REFERENCES "agents"("id") ON DELETE SET NULL,
  "title"      text,
  "mode"       text NOT NULL DEFAULT 'simulation',
  "messages"   jsonb NOT NULL DEFAULT '[]',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "lab_sessions_tenant_idx"       ON "lab_sessions"("tenant_id");
CREATE INDEX IF NOT EXISTS "lab_sessions_tenant_agent_idx" ON "lab_sessions"("tenant_id", "agent_id");
CREATE INDEX IF NOT EXISTS "lab_sessions_tenant_user_idx"  ON "lab_sessions"("tenant_id", "user_id");
