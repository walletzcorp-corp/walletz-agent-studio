import { pgTable, text, timestamp, jsonb, index } from 'drizzle-orm/pg-core';
import { createId } from '../utils/id';
import { tenants } from './tenants';
import { users } from './users';
import { agents } from './agents';

export const labSessions = pgTable(
  'lab_sessions',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    title: text('title'),
    /** 'simulation' — no external integrations required; 'integration' — uses real providers */
    mode: text('mode').notNull().default('simulation'),
    messages: jsonb('messages').notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantIdx: index('lab_sessions_tenant_idx').on(table.tenantId),
    tenantAgentIdx: index('lab_sessions_tenant_agent_idx').on(table.tenantId, table.agentId),
    tenantUserIdx: index('lab_sessions_tenant_user_idx').on(table.tenantId, table.userId),
  }),
);

export type LabSession = typeof labSessions.$inferSelect;
export type NewLabSession = typeof labSessions.$inferInsert;
