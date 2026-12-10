import type { OnModuleInit } from '@nestjs/common';
import { Injectable, Inject, NotFoundException, Logger } from '@nestjs/common';
import { eq, and, asc } from 'drizzle-orm';
import { DRIZZLE_TOKEN, type DrizzleDB } from '../../database/database.module';
import { verticalTemplates } from '../../database/schema/vertical-templates';
import type { VerticalTemplate } from '../../database/schema/vertical-templates';
import { VERTICAL_TEMPLATES_SEED, VERTICAL_TEMPLATE_CATEGORIES } from './vertical-templates.data';

@Injectable()
export class VerticalTemplatesService implements OnModuleInit {
  private readonly logger = new Logger(VerticalTemplatesService.name);

  constructor(@Inject(DRIZZLE_TOKEN) private readonly db: DrizzleDB) {}

  async onModuleInit() {
    try {
      const { inserted, skipped } = await this.seed();
      if (inserted > 0) {
        this.logger.log(`Vertical templates seeded: ${inserted} inserted, ${skipped} skipped`);
      }
    } catch (err) {
      this.logger.warn(`Vertical template seed failed (table may not exist yet): ${(err as Error).message}`);
    }
  }

  async findAll(category?: string): Promise<VerticalTemplate[]> {
    const baseQuery = this.db
      .select()
      .from(verticalTemplates)
      .where(
        category
          ? and(eq(verticalTemplates.active, true), eq(verticalTemplates.category, category))
          : eq(verticalTemplates.active, true),
      )
      .orderBy(asc(verticalTemplates.category), asc(verticalTemplates.name));

    return baseQuery;
  }

  async findBySlug(slug: string, version?: string): Promise<VerticalTemplate> {
    const [tpl] = await this.db
      .select()
      .from(verticalTemplates)
      .where(
        and(
          eq(verticalTemplates.slug, slug),
          version ? eq(verticalTemplates.version, version) : eq(verticalTemplates.active, true),
        ),
      )
      .limit(1);

    if (!tpl) throw new NotFoundException(`Template '${slug}' not found`);
    return tpl;
  }

  getCategories() {
    return VERTICAL_TEMPLATE_CATEGORIES;
  }

  /** Seed all templates (idempotent — skips existing slug+version pairs). */
  async seed(): Promise<{ inserted: number; skipped: number }> {
    let inserted = 0;
    let skipped = 0;

    for (const tpl of VERTICAL_TEMPLATES_SEED) {
      const existing = await this.db
        .select({ id: verticalTemplates.id })
        .from(verticalTemplates)
        .where(and(eq(verticalTemplates.slug, tpl.slug!), eq(verticalTemplates.version, tpl.version ?? '1')))
        .limit(1);

      if (existing.length > 0) {
        skipped++;
        continue;
      }

      await this.db.insert(verticalTemplates).values(tpl);
      inserted++;
    }

    return { inserted, skipped };
  }
}
