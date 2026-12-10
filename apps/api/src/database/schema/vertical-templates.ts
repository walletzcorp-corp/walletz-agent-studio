import {
  pgTable,
  text,
  timestamp,
  boolean,
  jsonb,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { createId } from '../utils/id';

export const verticalTemplates = pgTable(
  'vertical_templates',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull(),
    description: text('description').notNull(),
    icon: text('icon').notNull().default('🤖'),
    version: text('version').notNull().default('1'),
    defaultPersonality: jsonb('default_personality').notNull().default({}),
    defaultSystemInstructions: text('default_system_instructions'),
    defaultCapabilities: jsonb('default_capabilities').notNull().default([]),
    defaultEscalationRules: jsonb('default_escalation_rules').notNull().default({}),
    guardrails: jsonb('guardrails').notNull().default([]),
    onboardingQuestions: jsonb('onboarding_questions').notNull().default([]),
    suggestedIntegrations: jsonb('suggested_integrations').notNull().default([]),
    complianceRules: jsonb('compliance_rules').notNull().default([]),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    slugVersionIdx: uniqueIndex('vertical_templates_slug_version_idx').on(table.slug, table.version),
    categoryIdx: index('vertical_templates_category_idx').on(table.category),
    activeIdx: index('vertical_templates_active_idx').on(table.active),
  }),
);

export type VerticalTemplate = typeof verticalTemplates.$inferSelect;
export type NewVerticalTemplate = typeof verticalTemplates.$inferInsert;
