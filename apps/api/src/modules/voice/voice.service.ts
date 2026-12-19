import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { DRIZZLE_TOKEN, type DrizzleDB } from '../../database/database.module';
import { voiceProviderConnections, type VoiceConnectionStatus, type VoiceProviderConnection } from '../../database/schema/voice';
import { AuditService } from '../../shared/audit/audit.service';
import { EncryptionService } from '../../shared/crypto/encryption.service';
import { VapiClient } from './vapi.client';

export interface VoiceConnectionView {
  id: string;
  provider: string;
  keyMask: string;
  status: VoiceConnectionStatus;
  lastValidatedAt: Date | null;
  lastError: string | null;
  lastErrorAt: Date | null;
}

const toView = (row: VoiceProviderConnection): VoiceConnectionView => ({
  id: row.id,
  provider: row.provider,
  keyMask: `••••${row.keyLast4}`,
  status: row.status,
  lastValidatedAt: row.lastValidatedAt,
  lastError: row.lastError,
  lastErrorAt: row.lastErrorAt,
});

@Injectable()
export class VoiceService {
  constructor(
    @Inject(DRIZZLE_TOKEN) private readonly db: DrizzleDB,
    private readonly encryption: EncryptionService,
    private readonly audit: AuditService,
    private readonly vapi: VapiClient,
  ) {}

  private async find(tenantId: string): Promise<VoiceProviderConnection | null> {
    const [row] = await this.db
      .select()
      .from(voiceProviderConnections)
      .where(and(eq(voiceProviderConnections.tenantId, tenantId), isNull(voiceProviderConnections.deletedAt)))
      .limit(1);
    return row ?? null;
  }

  private async getOrThrow(tenantId: string): Promise<VoiceProviderConnection> {
    const row = await this.find(tenantId);
    if (!row) throw new NotFoundException('Nenhuma conta de telefonia conectada');
    return row;
  }

  async getConnection(tenantId: string): Promise<{ connection: VoiceConnectionView | null }> {
    const row = await this.find(tenantId);
    return { connection: row ? toView(row) : null };
  }

  /** Conecta ou troca a chave. A chave só é gravada depois que o fornecedor a aceita. */
  async connect(tenantId: string, apiKey: string, userId: string): Promise<VoiceConnectionView> {
    const key = apiKey.trim();
    const check = await this.vapi.checkKey(key);
    if (check.status !== 'connected') {
      await this.audit.log({
        tenantId,
        userId,
        action: 'voice.connection_rejected',
        resourceType: 'voice_provider_connection',
        metadata: { status: check.status },
      });
      throw new BadRequestException({ statusCode: 400, error: check.status.toUpperCase(), message: check.message });
    }

    const existing = await this.find(tenantId);
    const values = {
      encryptedApiKey: this.encryption.encrypt(key),
      keyLast4: key.slice(-4),
      status: 'connected' as const,
      lastValidatedAt: new Date(),
      lastError: null,
      lastErrorAt: null,
      updatedAt: new Date(),
    };
    const [row] = existing
      ? await this.db
          .update(voiceProviderConnections)
          .set(values)
          .where(and(eq(voiceProviderConnections.id, existing.id), eq(voiceProviderConnections.tenantId, tenantId)))
          .returning()
      : await this.db
          .insert(voiceProviderConnections)
          .values({ tenantId, createdByUserId: userId, ...values })
          .returning();

    await this.audit.log({
      tenantId,
      userId,
      action: existing ? 'voice.connection_key_rotated' : 'voice.connection_created',
      resourceType: 'voice_provider_connection',
      resourceId: row!.id,
      newState: { provider: row!.provider, keyLast4: row!.keyLast4 },
    });
    return toView(row!);
  }

  async test(tenantId: string, userId: string): Promise<VoiceConnectionView> {
    const existing = await this.getOrThrow(tenantId);
    const check = await this.vapi.checkKey(this.encryption.decrypt(existing.encryptedApiKey));
    const ok = check.status === 'connected';
    const [row] = await this.db
      .update(voiceProviderConnections)
      .set({
        status: check.status,
        lastValidatedAt: ok ? new Date() : existing.lastValidatedAt,
        lastError: check.message,
        lastErrorAt: ok ? null : new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(voiceProviderConnections.id, existing.id), eq(voiceProviderConnections.tenantId, tenantId)))
      .returning();
    await this.audit.log({
      tenantId,
      userId,
      action: 'voice.connection_tested',
      resourceType: 'voice_provider_connection',
      resourceId: existing.id,
      metadata: { status: check.status },
    });
    return toView(row!);
  }

  async disconnect(tenantId: string, userId: string): Promise<void> {
    const existing = await this.getOrThrow(tenantId);
    await this.db
      .update(voiceProviderConnections)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(voiceProviderConnections.id, existing.id), eq(voiceProviderConnections.tenantId, tenantId)));
    await this.audit.log({
      tenantId,
      userId,
      action: 'voice.connection_removed',
      resourceType: 'voice_provider_connection',
      resourceId: existing.id,
    });
  }
}
