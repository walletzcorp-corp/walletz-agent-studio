import {
  Injectable, Inject, Logger, NotFoundException,
  BadRequestException, ConflictException, UnauthorizedException,
  UnprocessableEntityException, BadGatewayException, OnModuleInit,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { WHATSAPP_INBOUND_QUEUE, type WhatsappInboundJobData } from './whatsapp.queue';
import * as crypto from 'crypto';
import { eq, and, isNull, ne, desc, or, inArray, gt } from 'drizzle-orm';
import type Redis from 'ioredis';
import { DRIZZLE_TOKEN, type DrizzleDB } from '../../database/database.module';
import {
  whatsappAccounts, whatsappMessageLogs, whatsappTemplates,
  type WhatsappAccount,
} from '../../database/schema/whatsapp';
import {
  conversations, messages, humanHandoffs,
} from '../../database/schema/conversations';
import {
  contacts, contactIdentities, consents, suppressions,
} from '../../database/schema/contacts';
import { agents } from '../../database/schema/agents';
import { AuditService } from '../../shared/audit/audit.service';
import { PlanLimitsService, type DbExecutor } from '../../shared/plans/plan-limits.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { EncryptionService } from '../../shared/crypto/encryption.service';
import { createId } from '../../database/utils/id';
import { LabService } from '../lab/lab.service';
import { AiProvidersService } from '../ai-providers/ai-providers.service';
import type { ConnectWhatsappDto, EmbeddedSignupDto, SendMessageDto, ConnectWhatsappWebDto } from './dto/connect-account.dto';
import { REDIS_TOKEN } from '../../shared/redis/redis.module';
import type { ChatMessageDto } from '../lab/dto/chat.dto';
import { classifyMetaSendError, describeFailure, isCallingOnlyError, type SendFailure } from './meta-errors';
import { WhatsAppGatewayService } from './gateway/whatsapp-gateway.service';
import type { IncomingChannelMessage } from './types/provider.types';
import { FEATURE_FLAGS } from './types/provider.types';

/** Configurável só para testes locais com uma Meta simulada. */
const META_GRAPH_URL = process.env.META_GRAPH_URL || 'https://graph.facebook.com/v22.0';

/** Mensagens anteriores da conversa enviadas ao agente (e o teto de texto, por custo). */
const HISTORY_MESSAGES = 20;
const HISTORY_MAX_CHARS = 8000;
/** A Meta só aceita texto livre até 24h depois da última mensagem do cliente. */
const SERVICE_WINDOW_MS = 24 * 3600_000;
/** Depois de uma recusa permanente da Meta, outras conversas não chamam a IA por este tempo. */
const SEND_BLOCK_TTL_SECONDS = 600;
const HEALTH_TTL_SECONDS = 600;
const DELIVERED_STATUSES = ['sent', 'delivered', 'read'] as const;

const sendBlockKey = (accountId: string): string => `wa:send-blocked:${accountId}`;
const healthKey = (accountId: string): string => `wa:health:${accountId}`;

/** Recusa permanente da Meta: tentar de novo não resolve. */
export class WhatsappSendError extends Error {
  constructor(readonly failure: SendFailure) {
    super(describeFailure(failure));
  }
}

export interface WhatsappSendHealth {
  send: 'available' | 'limited' | 'blocked' | 'unknown';
  reasons: Array<{ message: string; action?: string; code?: number }>;
  lastInboundAt: Date | null;
  lastSuccessAt: Date | null;
  lastFailure: { at: Date; message: string } | null;
  failedSinceLastSuccess: number;
  checkedAt: Date;
  /** A consulta à Meta falhou; o resto vem só do que a plataforma registrou. */
  metaUnavailable?: boolean;
}

type MetaHealth = { can: string | undefined; reasons: WhatsappSendHealth['reasons'] };

/** Texto de uma mensagem para o histórico do agente (mídia vira um marcador). */
function historyText(content: unknown): string {
  if (!content || typeof content !== 'object') return '';
  const c = content as Record<string, unknown>;
  if (typeof c['text'] === 'string') return c['text'];
  if (c['image']) return '[imagem]';
  if (c['audio']) return '[áudio]';
  if (c['video']) return '[vídeo]';
  if (c['document']) return '[documento]';
  return '[mensagem não suportada]';
}

export interface WhatsappAccountView {
  id: string;
  tenantId: string;
  displayName: string | null;
  phoneNumber: string | null;
  phoneNumberId: string | null;
  wabaId: string | null;
  status: WhatsappAccount['status'];
  qualityRating: string | null;
  messagingLimitTier: string | null;
  lastSyncedAt: Date | null;
  agentId: string | null;
  credentialSource: 'client' | 'embedded' | 'web';
  provider: string;
  hasAppSecret: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface WhatsappAccountConnectResult {
  account: WhatsappAccountView;
  /** Dados para colar no app Meta do cliente (WhatsApp → Configuração → Webhook). */
  webhook: { callbackUrl: string; verifyToken: string; fields: string[] };
  /** App inscrito na WABA (subscribed_apps). */
  subscribed: boolean;
  /** null = token permanente. */
  tokenExpiresAt: Date | null;
}

// Keywords that trigger opt-out (case-insensitive, trimmed)
const OPT_OUT_KEYWORDS = new Set([
  'stop', 'sair', 'cancelar', 'pare', 'parar', 'remover', 'descadastrar',
  'desinscrever', 'não quero', 'nao quero', 'opt out', 'optout',
  'unsubscribe', 'cancel',
]);

function isOptOutMessage(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  return OPT_OUT_KEYWORDS.has(normalized);
}

@Injectable()
export class WhatsappService implements OnModuleInit {
  private readonly logger = new Logger(WhatsappService.name);

  constructor(
    @Inject(DRIZZLE_TOKEN) private readonly db: DrizzleDB,
    private readonly httpService: HttpService,
    private readonly auditService: AuditService,
    private readonly encryptionService: EncryptionService,
    private readonly labService: LabService,
    private readonly planLimits: PlanLimitsService,
    private readonly webhooks: WebhooksService,
    private readonly aiProviders: AiProvidersService,
    @InjectQueue(WHATSAPP_INBOUND_QUEUE) private readonly inboundQueue: Queue<WhatsappInboundJobData>,
    @Inject(REDIS_TOKEN) private readonly redis: Redis,
    private readonly gateway: WhatsAppGatewayService,
  ) {
    this.gateway.onInbound((msg) => this.routeInboundFromGateway(msg));
  }

  async onModuleInit(): Promise<void> {
    if (!FEATURE_FLAGS.WHATSAPP_WEB_ENABLED()) return;
    // Reconnect all whatsapp_web accounts that were connected before restart
    const connected = await this.db
      .select()
      .from(whatsappAccounts)
      .where(and(
        eq(whatsappAccounts.provider, 'whatsapp_web'),
        eq(whatsappAccounts.status, 'connected'),
        isNull(whatsappAccounts.deletedAt),
      ));
    for (const account of connected) {
      this.logger.log(`Restoring WA Web session for account ${account.id}`);
      void this.restoreWhatsAppWebSession(account).catch((err) =>
        this.logger.error(`Failed to restore WA Web session ${account.id}: ${err}`),
      );
    }
  }

  private async restoreWhatsAppWebSession(account: WhatsappAccount): Promise<void> {
    const webProvider = this.gateway.getWhatsAppWebProvider();
    const savedState = account.encryptedSessionData
      ? this.encryptionService.tryDecrypt(account.encryptedSessionData)
      : undefined;
    if (!savedState) {
      await this.db.update(whatsappAccounts)
        .set({ status: 'waiting_qr', updatedAt: new Date() })
        .where(eq(whatsappAccounts.id, account.id));
      return;
    }
    const parsedState = JSON.parse(savedState);
    await webProvider.requestQr(
      account.id,
      () => { /* QR during restore means session expired — update status */ },
      async () => {
        this.logger.log(`WA Web session restored: ${account.id}`);
      },
      async (err) => {
        this.logger.warn(`WA Web session restore failed ${account.id}: ${err.message}`);
        await this.db.update(whatsappAccounts)
          .set({ status: 'waiting_qr', updatedAt: new Date() })
          .where(eq(whatsappAccounts.id, account.id));
      },
      {
        savedAuthState: parsedState,
        onSessionSaved: async (encryptedJson) => {
          await this.db.update(whatsappAccounts)
            .set({ encryptedSessionData: this.encryptionService.encrypt(encryptedJson), updatedAt: new Date() })
            .where(eq(whatsappAccounts.id, account.id));
        },
        encryptFn: (plain) => plain,
        onInbound: (msg) => this.gateway.routeInbound(msg),
      },
    );
  }

  /** WhatsApp oficial só nos planos que o incluem, até o limite de números. */
  private async assertCanConnectNumber(tenantId: string, phoneNumberId?: string): Promise<void> {
    await this.planLimits.assertFeature(tenantId, 'whatsapp');
    if (phoneNumberId) {
      const [same] = await this.db
        .select({ id: whatsappAccounts.id })
        .from(whatsappAccounts)
        .where(and(
          eq(whatsappAccounts.tenantId, tenantId),
          eq(whatsappAccounts.phoneNumberId, phoneNumberId),
          isNull(whatsappAccounts.deletedAt),
        ))
        .limit(1);
      if (same) return;
    }
    await this.planLimits.assertCanAdd(tenantId, 'whatsappNumbers');
  }

  /**
   * Usar um número exige, a cada operação: organização ativa, WhatsApp no plano e o número
   * dentro do limite. Depois de um rebaixamento, os números mais novos ficam bloqueados.
   */
  private assertAccountUsable(tenantId: string, accountId: string): Promise<void> {
    return this.planLimits.assertUsable(tenantId, {
      feature: 'whatsapp',
      item: { resource: 'whatsappNumbers', id: accountId },
    });
  }

  // ─── Accounts ────────────────────────────────────────────────────────────────

  async listAccounts(tenantId: string): Promise<WhatsappAccount[]> {
    return this.db
      .select()
      .from(whatsappAccounts)
      .where(and(eq(whatsappAccounts.tenantId, tenantId), isNull(whatsappAccounts.deletedAt)));
  }

  async getAccount(tenantId: string, accountId: string): Promise<WhatsappAccount> {
    const [account] = await this.db
      .select()
      .from(whatsappAccounts)
      .where(and(
        eq(whatsappAccounts.id, accountId),
        eq(whatsappAccounts.tenantId, tenantId),
        isNull(whatsappAccounts.deletedAt),
      ));
    if (!account) throw new NotFoundException('WhatsApp account not found');
    return account;
  }

  /** Conta como sai da API: nunca expõe token, App Secret nem token de verificação. */
  toView(account: WhatsappAccount): WhatsappAccountView {
    return {
      id: account.id,
      tenantId: account.tenantId,
      displayName: account.displayName,
      phoneNumber: account.phoneNumber,
      phoneNumberId: account.phoneNumberId,
      wabaId: account.wabaId,
      status: account.status,
      qualityRating: account.qualityRating,
      messagingLimitTier: account.messagingLimitTier,
      lastSyncedAt: account.lastSyncedAt,
      agentId: account.agentId,
      credentialSource: account.credentialSource === 'client' ? 'client' : account.credentialSource === 'web' ? 'web' : 'embedded',
      provider: account.provider ?? 'meta_cloud',
      hasAppSecret: Boolean(account.appSecret),
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  }

  /** URL pública do webhook exclusivo deste número (configurada no app Meta do cliente). */
  webhookUrlFor(accountId: string): string {
    const base = (process.env.PUBLIC_API_URL ?? 'http://localhost:3001/api').replace(/\/$/, '');
    return `${base}/v1/webhook/whatsapp/${accountId}`;
  }

  /** Dados que o cliente cola no painel da Meta (Webhook → Callback URL e Verify token). */
  async webhookSetup(tenantId: string, accountId: string): Promise<{ callbackUrl: string; verifyToken: string; fields: string[] }> {
    const account = await this.getAccount(tenantId, accountId);
    await this.assertAccountUsable(tenantId, account.id);
    if (account.credentialSource !== 'client') {
      throw new BadRequestException('Este número foi conectado pelo app da Walletz; o webhook já é gerenciado pela plataforma.');
    }
    return { callbackUrl: this.webhookUrlFor(account.id), verifyToken: account.verifyToken!, fields: ['messages'] };
  }

  /** Mensagem de erro legível de uma resposta da Graph API (axios) — NÃO usar em contexto de credenciais. */
  private metaError(err: unknown): string {
    const data = (err as { response?: { data?: { error?: { message?: string; code?: number } } } })?.response?.data?.error;
    if (data?.message) return `${data.message}${data.code ? ` (código ${data.code})` : ''}`;
    return err instanceof Error ? err.message : String(err);
  }

  /** Extrai apenas campos seguros de um erro Meta para logging — nunca inclui secrets, tokens ou cabeçalhos. */
  private extractMetaError(err: unknown): { httpStatus?: number; code?: number; subcode?: number; fbtrace?: string; type?: string } {
    const resp = (err as { response?: { status?: number; data?: { error?: { code?: number; error_subcode?: number; fbtrace_id?: string; type?: string } } } })?.response;
    const error = resp?.data?.error;
    return {
      httpStatus: resp?.status,
      code: error?.code,
      subcode: error?.error_subcode,
      fbtrace: error?.fbtrace_id,
      type: error?.type,
    };
  }

  /**
   * Valida as credenciais do app Meta do próprio cliente seguindo o fluxo oficial:
   * 1. App ID + App Secret → App Access Token (oauth/access_token)
   * 2. debug_token com App Access Token → valida System User Token
   * 3. Verifica app_id, is_valid, e ambas as permissões de WhatsApp
   * 4. Valida WABA ID e Phone Number ID com o System User Token
   *
   * NUNCA registra: App Secret, System User Token, cabeçalho Authorization.
   * Registra de forma segura: HTTP status, Meta error code, subcode, fbtrace_id.
   */
  private async validateClientCredentials(input: {
    appId: string;
    appSecret: string;
    accessToken: string;
    wabaId: string;
    phoneNumberId: string;
  }): Promise<{ displayName?: string; phoneNumber?: string; tokenExpiresAt: Date | null }> {

    // ── Passo 1: App ID + App Secret → App Access Token ──────────────────────────
    let appAccessToken: string;
    try {
      const tokenResp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/oauth/access_token`, {
          params: {
            client_id: input.appId,
            client_secret: input.appSecret,
            grant_type: 'client_credentials',
          },
        }),
      );
      const tokenData = tokenResp.data as { access_token?: string };
      if (!tokenData.access_token) throw new Error('access_token ausente na resposta');
      appAccessToken = tokenData.access_token;
    } catch (err) {
      const e = this.extractMetaError(err);
      this.logger.warn(`APP_CREDENTIALS_INVALID appId=${input.appId} httpStatus=${e.httpStatus} code=${e.code} subcode=${e.subcode} fbtrace=${e.fbtrace}`);
      throw new BadRequestException({
        code: 'APP_CREDENTIALS_INVALID',
        message: 'App ID ou App Secret inválidos. Verifique as credenciais do seu app Meta.',
      });
    }

    // ── Passo 2: Consultar app via App Access Token (confirmação do app) ──────────
    try {
      await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/${input.appId}`, {
          params: { fields: 'id,name', access_token: appAccessToken },
        }),
      );
    } catch (err) {
      const e = this.extractMetaError(err);
      this.logger.warn(`APP_CREDENTIALS_INVALID (app lookup) appId=${input.appId} httpStatus=${e.httpStatus} code=${e.code} subcode=${e.subcode} fbtrace=${e.fbtrace}`);
      throw new BadRequestException({
        code: 'APP_CREDENTIALS_INVALID',
        message: 'Não foi possível confirmar o app Meta. Verifique o App ID.',
      });
    }

    // ── Passo 3: Validar System User Token via debug_token ────────────────────────
    let debug: {
      is_valid?: boolean;
      app_id?: string;
      scopes?: string[];
      expires_at?: number;
      error?: { message?: string; code?: number };
    } | undefined;
    try {
      const resp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/debug_token`, {
          params: { input_token: input.accessToken, access_token: appAccessToken },
        }),
      );
      debug = (resp.data as { data?: typeof debug }).data;
    } catch (err) {
      const e = this.extractMetaError(err);
      this.logger.warn(`SYSTEM_USER_TOKEN_INVALID (debug_token failed) appId=${input.appId} httpStatus=${e.httpStatus} code=${e.code} subcode=${e.subcode} fbtrace=${e.fbtrace}`);
      throw new BadRequestException({
        code: 'SYSTEM_USER_TOKEN_INVALID',
        message: 'Token do Usuário do Sistema inválido ou expirado.',
      });
    }

    // ── Passo 4a: Verificar is_valid ──────────────────────────────────────────────
    if (!debug?.is_valid) {
      this.logger.warn(`SYSTEM_USER_TOKEN_INVALID is_valid=false appId=${input.appId} metaMsg=${debug?.error?.message ?? ''}`);
      throw new BadRequestException({
        code: 'SYSTEM_USER_TOKEN_INVALID',
        message: 'Token do Usuário do Sistema inválido ou expirado.',
      });
    }

    // ── Passo 4b: Verificar app_id do token ───────────────────────────────────────
    if (debug.app_id && debug.app_id !== input.appId) {
      this.logger.warn(`TOKEN_APP_MISMATCH tokenAppId=${debug.app_id} expectedAppId=${input.appId}`);
      throw new BadRequestException({
        code: 'TOKEN_APP_MISMATCH',
        message: 'O token pertence a outro app da Meta. Gere um token no mesmo app informado.',
      });
    }

    // ── Passo 4c: Verificar permissões obrigatórias ───────────────────────────────
    const scopes = debug.scopes ?? [];
    const requiredScopes = ['whatsapp_business_management', 'whatsapp_business_messaging'];
    const missingScopes = requiredScopes.filter((s) => !scopes.includes(s));
    if (missingScopes.length > 0) {
      this.logger.warn(`MISSING_WHATSAPP_PERMISSIONS appId=${input.appId} missing=${missingScopes.join(',')}`);
      throw new BadRequestException({
        code: 'MISSING_WHATSAPP_PERMISSIONS',
        message: `Permissões ausentes no token: ${missingScopes.join(', ')}. Gere um novo token de Usuário do Sistema com essas permissões.`,
      });
    }

    // ── Passo 5+6: Validar WABA e Phone Number ────────────────────────────────
    // GET /{wabaId}/phone_numbers requer whatsapp_business_management. Para WABAs
    // com subcode 2388339 ("not supported for this account"), tentamos GET
    // /{phoneNumberId} direto como fallback — o token já foi validado acima.
    let phone: { id: string; display_phone_number?: string; verified_name?: string } | undefined;
    try {
      const resp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/${input.wabaId}/phone_numbers`, {
          params: { access_token: input.accessToken, fields: 'id,display_phone_number,verified_name' },
        }),
      );
      const phones = (resp.data as { data?: typeof phone[] }).data ?? [];
      phone = phones.find((p) => p?.id === input.phoneNumberId);
      if (!phone) {
        throw new BadRequestException({
          code: 'PHONE_NUMBER_NOT_ACCESSIBLE',
          message: 'Este Phone Number ID não pertence à conta WhatsApp Business (WABA) informada.',
        });
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      const e = this.extractMetaError(err);
      this.logger.warn(`PHONE_NUMBER_LIST_FAILED wabaId=${input.wabaId} httpStatus=${e.httpStatus} code=${e.code} subcode=${e.subcode} fbtrace=${e.fbtrace} — trying GET /${input.phoneNumberId}`);
      try {
        const resp2 = await firstValueFrom(
          this.httpService.get(`${META_GRAPH_URL}/${input.phoneNumberId}`, {
            params: { access_token: input.accessToken, fields: 'id,display_phone_number,verified_name' },
          }),
        );
        phone = resp2.data as typeof phone;
      } catch (err2) {
        const e2 = this.extractMetaError(err2);
        this.logger.warn(`PHONE_NUMBER_DIRECT_LOOKUP_FAILED phoneNumberId=${input.phoneNumberId} httpStatus=${e2.httpStatus} code=${e2.code}`);
        // Prossegue sem dados de exibição — token e WABA já foram validados acima
      }
    }

    return {
      ...(phone?.verified_name ? { displayName: phone.verified_name } : {}),
      ...(phone?.display_phone_number ? { phoneNumber: phone.display_phone_number } : {}),
      tokenExpiresAt: debug.expires_at ? new Date(debug.expires_at * 1000) : null,
    };
  }

  /** Inscreve o app do cliente para receber os eventos da WABA (sem isso o webhook não recebe mensagens). */
  private async subscribeApp(wabaId: string, accessToken: string): Promise<{
    success: boolean;
    error?: { httpStatus?: number; code?: number; subcode?: number; message?: string; type?: string; fbtrace?: string };
  }> {
    try {
      await firstValueFrom(
        this.httpService.post(`${META_GRAPH_URL}/${wabaId}/subscribed_apps`, null, { params: { access_token: accessToken } }),
      );
      return { success: true };
    } catch (err) {
      const e = this.extractMetaError(err);
      this.logger.warn(`WABA_SUBSCRIBE_FAILED wabaId=${wabaId} httpStatus=${e.httpStatus} code=${e.code} subcode=${e.subcode} fbtrace=${e.fbtrace}`);
      return { success: false, error: { ...e, message: this.metaError(err) } };
    }
  }

  /** Reinscreveu o app na WABA e verifica a lista de apps inscritos. Retorna diagnóstico completo. */
  async resubscribeWaba(tenantId: string, accountId: string): Promise<{
    success: boolean;
    subscribed: boolean;
    subscribedApps: Array<{ id: string; name?: string }>;
    error?: { httpStatus?: number; code?: number; subcode?: number; message?: string; type?: string; fbtrace?: string };
  }> {
    const account = await this.getAccount(tenantId, accountId);
    await this.assertAccountUsable(tenantId, account.id);
    const accessToken = this.decryptToken(account);

    const subResult = await this.subscribeApp(account.wabaId!, accessToken);
    if (!subResult.success) {
      return { success: false, subscribed: false, subscribedApps: [], error: subResult.error };
    }

    // Verificar lista de apps inscritos (GET /{wabaId}/subscribed_apps)
    let subscribedApps: Array<{ id: string; name?: string }> = [];
    try {
      const resp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/${account.wabaId}/subscribed_apps`, {
          params: { access_token: accessToken },
        }),
      );
      subscribedApps = (resp.data as { data?: typeof subscribedApps }).data ?? [];
    } catch (err) {
      const e = this.extractMetaError(err);
      this.logger.warn(`WABA_GET_SUBSCRIPTIONS_FAILED wabaId=${account.wabaId} httpStatus=${e.httpStatus} code=${e.code} subcode=${e.subcode}`);
    }

    await this.auditService.log({
      action: 'whatsapp.waba_resubscribed',
      resourceType: 'whatsapp_account',
      resourceId: accountId,
      tenantId,
      metadata: { wabaId: account.wabaId, subscribedCount: subscribedApps.length },
    });

    return { success: true, subscribed: true, subscribedApps };
  }

  /** Lista apps inscritos na WABA para diagnóstico. */
  async getWabaSubscriptions(tenantId: string, accountId: string): Promise<{
    subscribedApps: Array<{ id: string; name?: string }>;
    error?: { httpStatus?: number; code?: number; subcode?: number; message?: string; fbtrace?: string };
  }> {
    const account = await this.getAccount(tenantId, accountId);
    const accessToken = this.decryptToken(account);

    try {
      const resp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/${account.wabaId}/subscribed_apps`, {
          params: { access_token: accessToken },
        }),
      );
      return { subscribedApps: (resp.data as { data?: Array<{ id: string; name?: string }> }).data ?? [] };
    } catch (err) {
      const e = this.extractMetaError(err);
      return { subscribedApps: [], error: { ...e, message: this.metaError(err) } };
    }
  }

  async getMessageLogs(tenantId: string, accountId: string, limit = 20): Promise<{
    id: string; direction: string; status: string;
    to?: string | null; from?: string | null; messageType: string;
    providerMessageId?: string | null; errorCode?: string | null; errorMessage?: string | null;
    sentAt?: Date | null; failedAt?: Date | null; createdAt: Date;
  }[]> {
    await this.getAccount(tenantId, accountId);
    return this.db
      .select({
        id: whatsappMessageLogs.id, direction: whatsappMessageLogs.direction,
        status: whatsappMessageLogs.status, to: whatsappMessageLogs.to,
        from: whatsappMessageLogs.from, messageType: whatsappMessageLogs.messageType,
        providerMessageId: whatsappMessageLogs.providerMessageId,
        errorCode: whatsappMessageLogs.errorCode, errorMessage: whatsappMessageLogs.errorMessage,
        sentAt: whatsappMessageLogs.sentAt, failedAt: whatsappMessageLogs.failedAt,
        createdAt: whatsappMessageLogs.createdAt,
      })
      .from(whatsappMessageLogs)
      .where(and(eq(whatsappMessageLogs.tenantId, tenantId), eq(whatsappMessageLogs.accountId, accountId)))
      .orderBy(desc(whatsappMessageLogs.createdAt))
      .limit(limit);
  }

  private async assertAgentOfTenant(tenantId: string, agentId: string | null | undefined): Promise<void> {
    if (!agentId) return;
    const [agent] = await this.db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.tenantId, tenantId), isNull(agents.deletedAt)))
      .limit(1);
    if (!agent) throw new NotFoundException('Agente não encontrado');
  }

  /**
   * Conecta um número usando o app Meta do PRÓPRIO cliente (token permanente de
   * Usuário do Sistema + App Secret). Cada número ganha webhook e token de verificação próprios.
   */
  async connectAccount(dto: ConnectWhatsappDto, tenantId: string, userId: string): Promise<WhatsappAccountConnectResult> {
    const phoneNumberId = dto.phoneNumberId.trim();
    const [existing] = await this.db
      .select()
      .from(whatsappAccounts)
      .where(eq(whatsappAccounts.phoneNumberId, phoneNumberId));

    if (existing && existing.tenantId !== tenantId && !existing.deletedAt) {
      throw new ConflictException('Este número já está conectado em outra organização.');
    }
    await this.assertCanConnectNumber(tenantId, phoneNumberId);
    await this.assertAgentOfTenant(tenantId, dto.agentId);

    const accessToken = dto.accessToken.trim();
    const appSecret = dto.appSecret.trim();
    const meta = await this.validateClientCredentials({
      appId: dto.appId.trim(),
      appSecret,
      accessToken,
      wabaId: dto.wabaId.trim(),
      phoneNumberId,
    });

    const accountId = existing && existing.tenantId === tenantId ? existing.id : createId();
    const verifyToken = crypto.randomBytes(24).toString('base64url');
    const values = {
      wabaId: dto.wabaId.trim(),
      accessToken: this.encryptionService.encrypt(accessToken),
      appSecret: this.encryptionService.encrypt(appSecret),
      verifyToken,
      webhookUrl: this.webhookUrlFor(accountId),
      displayName: meta.displayName ?? null,
      phoneNumber: meta.phoneNumber ?? null,
      status: 'connected' as const,
      credentialSource: 'client',
      agentId: dto.agentId ?? null,
      deletedAt: null,
      updatedAt: new Date(),
    };

    const upsert = (db: DbExecutor) =>
      db
        .insert(whatsappAccounts)
        .values({ id: accountId, tenantId, phoneNumberId, connectedByUserId: userId, ...values })
        .onConflictDoUpdate({ target: whatsappAccounts.phoneNumberId, set: { tenantId, connectedByUserId: userId, ...values } })
        .returning();
    // Número novo reserva a vaga com trava; o mesmo número só atualiza as credenciais.
    const [account] = existing && existing.tenantId === tenantId
      ? await upsert(this.db)
      : await this.planLimits.withSlot(tenantId, 'whatsappNumbers', upsert);

    const { success: subscribed } = await this.subscribeApp(values.wabaId, accessToken);

    await this.auditService.log({
      action: 'whatsapp.account_connected',
      resourceType: 'whatsapp_account',
      resourceId: account!.id,
      tenantId,
      userId,
      metadata: { phoneNumberId, wabaId: values.wabaId, source: 'client', subscribed, tokenExpiresAt: meta.tokenExpiresAt?.toISOString() ?? 'never' },
    });

    void this.syncTemplates(account!.id, tenantId).catch((e) => this.logger.warn(`Template sync failed: ${e}`));

    return {
      account: this.toView(account!),
      webhook: { callbackUrl: this.webhookUrlFor(account!.id), verifyToken, fields: ['messages'] },
      subscribed,
      tokenExpiresAt: meta.tokenExpiresAt,
    };
  }

  /** Troca o token e/ou o App Secret (validados antes de substituir). */
  async updateCredentials(
    tenantId: string,
    accountId: string,
    dto: { appId: string; accessToken?: string; appSecret?: string },
    userId: string,
  ): Promise<WhatsappAccountView> {
    const account = await this.getAccount(tenantId, accountId);
    await this.assertAccountUsable(tenantId, account.id);
    const accessToken = dto.accessToken?.trim() || this.decryptToken(account);
    const appSecret = dto.appSecret?.trim() || (account.appSecret ? this.encryptionService.tryDecrypt(account.appSecret) : null);
    if (!appSecret) throw new BadRequestException('Informe o App Secret do app da Meta.');
    const meta = await this.validateClientCredentials({
      appId: dto.appId.trim(),
      appSecret,
      accessToken,
      wabaId: account.wabaId!,
      phoneNumberId: account.phoneNumberId!,
    });
    const [updated] = await this.db
      .update(whatsappAccounts)
      .set({
        accessToken: this.encryptionService.encrypt(accessToken),
        appSecret: this.encryptionService.encrypt(appSecret),
        credentialSource: 'client',
        status: 'connected',
        ...(meta.displayName ? { displayName: meta.displayName } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(whatsappAccounts.id, accountId), eq(whatsappAccounts.tenantId, tenantId)))
      .returning();
    await this.subscribeApp(account.wabaId!, accessToken);
    await this.auditService.log({
      action: 'whatsapp.credentials_updated',
      resourceType: 'whatsapp_account',
      resourceId: accountId,
      tenantId,
      userId,
      metadata: { tokenRotated: Boolean(dto.accessToken), appSecretRotated: Boolean(dto.appSecret) },
    });
    return this.toView(updated!);
  }

  /** Define qual agente responde neste número (null = primeiro agente publicado). */
  async setAccountAgent(tenantId: string, accountId: string, agentId: string | null, userId: string): Promise<WhatsappAccountView> {
    const account = await this.getAccount(tenantId, accountId);
    await this.assertAccountUsable(tenantId, account.id);
    await this.assertAgentOfTenant(tenantId, agentId);
    if (agentId) await this.planLimits.assertWithinPlan(tenantId, 'agents', agentId);
    const [updated] = await this.db
      .update(whatsappAccounts)
      .set({ agentId, updatedAt: new Date() })
      .where(and(eq(whatsappAccounts.id, accountId), eq(whatsappAccounts.tenantId, tenantId)))
      .returning();
    await this.auditService.log({
      action: 'whatsapp.agent_set',
      resourceType: 'whatsapp_account',
      resourceId: accountId,
      tenantId,
      userId,
      previousState: { agentId: account.agentId },
      newState: { agentId },
    });
    return this.toView(updated!);
  }

  // ─── Embedded Signup ─────────────────────────────────────────────────────────

  async embeddedSignup(dto: EmbeddedSignupDto, tenantId: string, userId: string): Promise<WhatsappAccount> {
    await this.assertCanConnectNumber(tenantId, dto.phoneNumberId);
    const appId = process.env.META_APP_ID;
    const appSecret = process.env.META_APP_SECRET;
    if (!appId || !appSecret) {
      throw new BadRequestException('Configuração Meta não disponível neste ambiente.');
    }

    // 1. Exchange authorization code for access token (backend-only — never in browser)
    let accessToken: string;
    try {
      const tokenResp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/oauth/access_token`, {
          params: {
            client_id: appId,
            client_secret: appSecret,
            code: dto.code,
          },
        }),
      );
      const tokenData = tokenResp.data as { access_token?: string; error?: { message: string } };
      if (!tokenData.access_token) {
        throw new Error(tokenData.error?.message ?? 'Token não retornado');
      }
      accessToken = tokenData.access_token;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Embedded Signup token exchange failed: ${msg}`);
      throw new BadRequestException('Não foi possível concluir a autorização com a Meta. Tente novamente.');
    }

    // 2. Resolve WABA ID and Phone Number ID
    let wabaId = dto.wabaId;
    let phoneNumberId = dto.phoneNumberId;
    let displayName: string | undefined;
    let phoneNumber: string | undefined;

    if (!wabaId) {
      // Get WABAs granted to this token
      try {
        const wabaResp = await firstValueFrom(
          this.httpService.get(`${META_GRAPH_URL}/me/businesses`, {
            params: { access_token: accessToken, fields: 'whatsapp_business_accounts' },
          }),
        );
        const bizData = wabaResp.data as { data?: Array<{ whatsapp_business_accounts?: { data?: Array<{ id: string }> } }> };
        wabaId = bizData.data?.[0]?.whatsapp_business_accounts?.data?.[0]?.id;
      } catch (err) {
        this.logger.warn(`Could not auto-resolve WABA ID: ${err instanceof Error ? err.message : err}`);
      }
    }

    if (wabaId && !phoneNumberId) {
      try {
        const phoneResp = await firstValueFrom(
          this.httpService.get(`${META_GRAPH_URL}/${wabaId}/phone_numbers`, {
            params: { access_token: accessToken, fields: 'display_phone_number,verified_name,id,status' },
          }),
        );
        const phoneData = phoneResp.data as { data?: Array<{ id: string; display_phone_number?: string; verified_name?: string; status?: string }> };
        const firstPhone = phoneData.data?.[0];
        if (firstPhone) {
          phoneNumberId = firstPhone.id;
          phoneNumber = firstPhone.display_phone_number;
          displayName = firstPhone.verified_name;
        }
      } catch (err) {
        this.logger.warn(`Could not auto-resolve Phone Number ID: ${err instanceof Error ? err.message : err}`);
      }
    }

    if (!phoneNumberId || !wabaId) {
      throw new BadRequestException('Não conseguimos identificar o número de WhatsApp autorizado. Tente novamente.');
    }

    // 3. If display info still missing, fetch it directly
    if (!displayName || !phoneNumber) {
      try {
        const infoResp = await firstValueFrom(
          this.httpService.get(`${META_GRAPH_URL}/${phoneNumberId}`, {
            params: { fields: 'display_phone_number,verified_name', access_token: accessToken },
          }),
        );
        const infoData = infoResp.data as { display_phone_number?: string; verified_name?: string };
        phoneNumber = phoneNumber ?? infoData.display_phone_number;
        displayName = displayName ?? infoData.verified_name;
      } catch { /* use what we have */ }
    }

    // 4. Persist — internal verify token is always generated by us, never exposed to user
    const verifyToken = crypto.randomBytes(32).toString('hex');
    const encryptedAccessToken = this.encryptionService.encrypt(accessToken);

    const [account] = await this.db
      .insert(whatsappAccounts)
      .values({
        tenantId,
        phoneNumberId,
        wabaId,
        accessToken: encryptedAccessToken,
        verifyToken,
        displayName,
        phoneNumber,
        status: 'connected',
        connectedByUserId: userId,
      })
      .onConflictDoUpdate({
        target: whatsappAccounts.phoneNumberId,
        set: {
          accessToken: encryptedAccessToken,
          displayName,
          phoneNumber,
          status: 'connected',
          updatedAt: new Date(),
        },
      })
      .returning();

    await this.auditService.log({
      action: 'whatsapp.embedded_signup_completed',
      resourceType: 'whatsapp_account',
      resourceId: account!.id,
      tenantId,
      userId,
      metadata: { path: dto.path ?? 'new', wabaId, phoneNumberId },
    });

    void this.syncTemplates(account!.id, tenantId).catch((e) =>
      this.logger.warn(`Template sync after embedded signup failed: ${e}`),
    );

    return account!;
  }

  /**
   * Reconnect an existing account after token expiry.
   * Runs the same Embedded Signup flow but upserts the existing accountId.
   */
  async reconnectAccount(
    accountId: string,
    dto: EmbeddedSignupDto,
    tenantId: string,
    userId: string,
  ): Promise<WhatsappAccount> {
    const existing = await this.getAccount(tenantId, accountId);
    await this.assertAccountUsable(tenantId, existing.id);
    // Reuse the embedded signup flow — it upserts on phoneNumberId conflict
    dto.phoneNumberId = dto.phoneNumberId ?? existing.phoneNumberId!;
    dto.wabaId = dto.wabaId ?? existing.wabaId!;
    const account = await this.embeddedSignup(dto, tenantId, userId);

    await this.auditService.log({
      action: 'whatsapp.account_reconnected',
      resourceType: 'whatsapp_account',
      resourceId: accountId,
      tenantId,
      userId,
      metadata: { phoneNumberId: account.phoneNumberId },
    });

    return account;
  }

  async disconnectAccount(tenantId: string, accountId: string, userId: string): Promise<void> {
    await this.getAccount(tenantId, accountId);
    await this.db
      .update(whatsappAccounts)
      .set({ status: 'disconnected', deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(whatsappAccounts.id, accountId), eq(whatsappAccounts.tenantId, tenantId)));

    await this.auditService.log({
      action: 'whatsapp.account_disconnected',
      resourceType: 'whatsapp_account',
      resourceId: accountId,
      tenantId,
      userId,
    });
  }

  // ─── WhatsApp Web (QR Code) ──────────────────────────────────────────────────

  async connectWhatsappWeb(tenantId: string, userId: string, dto: ConnectWhatsappWebDto): Promise<{ accountId: string }> {
    if (!FEATURE_FLAGS.WHATSAPP_WEB_ENABLED()) {
      throw new BadRequestException('WhatsApp Web está desativado neste ambiente.');
    }
    await this.planLimits.assertFeature(tenantId, 'whatsapp');
    await this.planLimits.assertCanAdd(tenantId, 'whatsappNumbers');

    const [account] = await this.db
      .insert(whatsappAccounts)
      .values({
        tenantId,
        provider: 'whatsapp_web',
        displayName: dto.displayName ?? 'WhatsApp Web',
        credentialSource: 'web',
        status: 'waiting_qr',
        agentId: dto.agentId ?? null,
        connectedByUserId: userId,
        phoneNumberId: null,
        wabaId: null,
        accessToken: null,
        verifyToken: null,
      })
      .returning();

    await this.auditService.log({
      action: 'whatsapp.web_connect_initiated',
      resourceType: 'whatsapp_account',
      resourceId: account!.id,
      tenantId,
      userId,
    });

    return { accountId: account!.id };
  }

  async streamQrCode(
    tenantId: string,
    accountId: string,
    onEvent: (event: 'qr' | 'connected' | 'error', data: string) => void,
  ): Promise<void> {
    if (!FEATURE_FLAGS.WHATSAPP_WEB_ENABLED()) {
      onEvent('error', 'WhatsApp Web desativado');
      return;
    }
    const account = await this.getAccount(tenantId, accountId);
    if (account.provider !== 'whatsapp_web') {
      onEvent('error', 'Esta conta não usa QR Code');
      return;
    }

    const webProvider = this.gateway.getWhatsAppWebProvider();

    const savedState = account.encryptedSessionData
      ? this.encryptionService.tryDecrypt(account.encryptedSessionData)
      : undefined;

    const parsedState = savedState ? JSON.parse(savedState) : undefined;

    await webProvider.requestQr(
      account.id,
      (qr) => onEvent('qr', qr),
      async () => {
        await this.db
          .update(whatsappAccounts)
          .set({ status: 'connected', phoneNumber: null, updatedAt: new Date() })
          .where(and(eq(whatsappAccounts.id, accountId), eq(whatsappAccounts.tenantId, tenantId)));
        onEvent('connected', accountId);
      },
      async (err) => {
        await this.db
          .update(whatsappAccounts)
          .set({ status: 'error', updatedAt: new Date() })
          .where(and(eq(whatsappAccounts.id, accountId), eq(whatsappAccounts.tenantId, tenantId)));
        onEvent('error', err.message);
      },
      {
        savedAuthState: parsedState,
        onSessionSaved: async (encryptedJson) => {
          await this.db
            .update(whatsappAccounts)
            .set({ encryptedSessionData: this.encryptionService.encrypt(encryptedJson), updatedAt: new Date() })
            .where(and(eq(whatsappAccounts.id, accountId), eq(whatsappAccounts.tenantId, tenantId)));
        },
        encryptFn: (plain) => plain,
        onInbound: (msg) => this.gateway.routeInbound(msg),
      },
    );
  }

  private async routeInboundFromGateway(msg: IncomingChannelMessage): Promise<void> {
    const account = await this.db
      .select()
      .from(whatsappAccounts)
      .where(and(eq(whatsappAccounts.id, msg.connectionId), isNull(whatsappAccounts.deletedAt)))
      .limit(1)
      .then((r) => r[0]);

    if (!account) {
      this.logger.warn(`Gateway inbound: account ${msg.connectionId} not found`);
      return;
    }

    const waMessage: WaMessage = {
      id: msg.id,
      from: msg.from,
      timestamp: String(Math.floor(msg.timestamp.getTime() / 1000)),
      type: msg.type as WaMessage['type'],
      text: msg.text ? { body: msg.text } : undefined,
    };

    await this.inboundQueue.add(
      `inbound-gw-${msg.id}`,
      { phoneNumberId: account.phoneNumberId ?? account.id, message: waMessage },
      {
        jobId: `wa-inbound-${msg.id}`,
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 200 },
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
      },
    );
  }

  /**
   * Detects Meta token expiry/revocation (error codes 190, 102, 463)
   * and marks the account as needing reconnection.
   */
  private async handleApiError(err: unknown, accountId: string, tenantId: string): Promise<void> {
    const body = (err as { response?: { data?: { error?: { code?: number } } } })
      ?.response?.data?.error;
    const tokenExpiryCodes = [190, 102, 463, 467];
    if (body?.code && tokenExpiryCodes.includes(body.code)) {
      this.logger.warn(`Token expired/invalid for account ${accountId} (code ${body.code}) — marking for reconnection`);
      await this.db
        .update(whatsappAccounts)
        .set({ status: 'error', updatedAt: new Date() })
        .where(and(eq(whatsappAccounts.id, accountId), eq(whatsappAccounts.tenantId, tenantId)));
      await this.auditService.log({
        action: 'whatsapp.token_expired',
        resourceType: 'whatsapp_account',
        resourceId: accountId,
        tenantId,
        metadata: { errorCode: body.code },
      });
    }
  }

  /** Returns plaintext access token from stored (encrypted) value. */
  private decryptToken(account: WhatsappAccount): string {
    return this.encryptionService.tryDecrypt(account.accessToken!) ?? account.accessToken!;
  }

  // ─── Messaging ───────────────────────────────────────────────────────────────

  async sendTextMessage(
    tenantId: string,
    accountId: string,
    dto: SendMessageDto,
  ): Promise<{ messageId: string; status: string }> {
    const account = await this.getAccount(tenantId, accountId);
    await this.assertAccountUsable(tenantId, account.id);

    if (account.status !== 'connected') {
      throw new BadRequestException('WhatsApp account is not connected');
    }

    if (dto.idempotencyKey) {
      const [dup] = await this.db
        .select({ id: whatsappMessageLogs.id })
        .from(whatsappMessageLogs)
        .where(and(
          eq(whatsappMessageLogs.tenantId, tenantId),
          eq(whatsappMessageLogs.idempotencyKey, dto.idempotencyKey),
        ))
        .limit(1);
      if (dup) return { messageId: dup.id, status: 'deduplicated' };
    }

    const logId = createId();
    const idempotencyKey = dto.idempotencyKey ?? logId;

    await this.db.insert(whatsappMessageLogs).values({
      id: logId,
      tenantId,
      accountId,
      direction: 'outbound',
      status: 'pending',
      to: dto.to,
      messageType: 'text',
      content: { text: dto.text },
      idempotencyKey,
    });

    try {
      let providerMsgId: string;

      if (account.provider === 'whatsapp_web') {
        providerMsgId = await this.gateway.send('whatsapp_web', {
          connectionId: account.id,
          recipient: dto.to.replace(/^\+/, ''),
          type: 'text',
          content: { text: dto.text },
          idempotencyKey,
        });
      } else {
        const bearerToken = this.decryptToken(account);
        const resp = await firstValueFrom(
          this.httpService.post(
            `${META_GRAPH_URL}/${account.phoneNumberId}/messages`,
            {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: dto.to,
              type: 'text',
              text: { preview_url: false, body: dto.text },
            },
            { headers: { Authorization: `Bearer ${bearerToken}` } },
          ),
        );
        const data = resp.data as { messages?: Array<{ id: string }> };
        providerMsgId = data.messages?.[0]?.id ?? '';
      }

      await this.db
        .update(whatsappMessageLogs)
        .set({ status: 'sent', providerMessageId: providerMsgId, sentAt: new Date() })
        .where(eq(whatsappMessageLogs.id, logId));

      return { messageId: logId, status: 'sent' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.db
        .update(whatsappMessageLogs)
        .set({ status: 'failed', errorMessage: msg, failedAt: new Date() })
        .where(eq(whatsappMessageLogs.id, logId));
      await this.handleApiError(err, account.id, tenantId);
      throw new BadRequestException(`Falha ao enviar mensagem: ${msg}`);
    }
  }

  private async sendAiReply(
    account: WhatsappAccount,
    to: string,
    text: string,
    conversationId: string,
    contactId: string,
    agentId: string,
    traceId: string,
    inboundMessageId: string,
  ): Promise<void> {
    if (!(await this.planLimits.isUsable(account.tenantId, {
      feature: 'whatsapp', item: { resource: 'whatsappNumbers', id: account.id },
    }))) {
      throw new Error(`Resposta bloqueada pelo plano: número ${account.id}`);
    }

    const idempotencyKey = `ai-in-${inboundMessageId}`;
    const [previous] = await this.db.select().from(whatsappMessageLogs)
      .where(and(eq(whatsappMessageLogs.tenantId, account.tenantId), eq(whatsappMessageLogs.idempotencyKey, idempotencyKey)))
      .limit(1);
    if (previous && ['sent', 'delivered', 'read'].includes(previous.status)) {
      this.logger.log(`Resposta já enviada para mensagem ${inboundMessageId}; ignorando retry`);
      return;
    }
    const storedText = previous && previous.content && typeof previous.content === 'object'
      ? String((previous.content as Record<string, unknown>)['text'] ?? text)
      : text;
    // A mensagem da conversa usa o mesmo ID do registro técnico: as duas mudam juntas.
    const logId = previous?.id ?? createId();
    if (!previous) {
      await this.db.insert(whatsappMessageLogs).values({
        id: logId,
        tenantId: account.tenantId,
        accountId: account.id,
        direction: 'outbound',
        status: 'pending',
        to,
        messageType: 'text',
        content: { text: storedText },
        conversationId,
        contactId,
        idempotencyKey,
      }).onConflictDoNothing();
      await this.db.insert(messages).values({
        id: logId,
        conversationId,
        tenantId: account.tenantId,
        direction: 'outbound',
        status: 'pending',
        content: { text: storedText },
        sentByAgentId: agentId,
        isAiGenerated: true,
        traceId,
      }).onConflictDoNothing();
    }
    // Registros anteriores a esta versão ligavam a mensagem pelo trace.
    const thisMessage = and(
      eq(messages.tenantId, account.tenantId),
      eq(messages.conversationId, conversationId),
      or(eq(messages.id, logId), eq(messages.traceId, traceId)),
    );

    try {
      const providerMsgId = await this.postText(account, to, storedText);
      await this.db.update(whatsappMessageLogs)
        .set({ status: 'sent', providerMessageId: providerMsgId, errorCode: null, errorMessage: null, sentAt: new Date() })
        .where(and(eq(whatsappMessageLogs.tenantId, account.tenantId), eq(whatsappMessageLogs.idempotencyKey, idempotencyKey)));
      await this.db.update(messages)
        .set({ status: 'sent', providerMessageId: providerMsgId, sentAt: new Date(), failedAt: null, failureReason: null })
        .where(thisMessage);
      await this.clearSendBlock(account.id);
    } catch (err) {
      const { errorMessage, failure } = this.describeSendError(err);
      this.logger.error(`AI reply send failed account=${account.id} inbound=${inboundMessageId}: ${errorMessage}`);
      await this.db.update(whatsappMessageLogs)
        .set({ status: 'failed', errorMessage, errorCode: failure.code?.toString() ?? null, failedAt: new Date() })
        .where(and(eq(whatsappMessageLogs.tenantId, account.tenantId), eq(whatsappMessageLogs.idempotencyKey, idempotencyKey)));
      await this.db.update(messages)
        .set({ status: 'failed', failedAt: new Date(), failureReason: describeFailure(failure) })
        .where(thisMessage);
      await this.handleApiError(err, account.id, account.tenantId);
      if (failure.kind === 'permanent') {
        await this.setSendBlock(account.id, failure);
        throw new WhatsappSendError(failure);
      }
      throw err;
    }
  }

  /** Envia texto pela Cloud API e devolve o ID da mensagem na Meta. */
  private async postText(account: WhatsappAccount, to: string, body: string): Promise<string> {
    if (account.provider === 'whatsapp_web') {
      return this.gateway.send('whatsapp_web', {
        connectionId: account.id,
        recipient: to.replace(/^\+/, ''),
        type: 'text',
        content: { text: body },
        idempotencyKey: `${account.id}-${Date.now()}`,
      });
    }

    const resp = await firstValueFrom(
      this.httpService.post(
        `${META_GRAPH_URL}/${account.phoneNumberId}/messages`,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: to.replace(/^\+/, ''),
          type: 'text',
          text: { preview_url: false, body },
        },
        { headers: { Authorization: `Bearer ${this.decryptToken(account)}` } },
      ),
    );
    const providerMsgId = (resp.data as { messages?: Array<{ id: string }> }).messages?.[0]?.id;
    if (!providerMsgId) throw new Error('Meta retornou HTTP sucesso sem messages[0].id');
    return providerMsgId;
  }

  /** Erro de envio para log (sem token) e a classificação para o painel. */
  private describeSendError(err: unknown): { errorMessage: string; failure: SendFailure } {
    const safe = this.extractMetaError(err);
    const metaMessage = (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message;
    const errorMessage = safe.code
      ? `Meta HTTP=${safe.httpStatus ?? '?'} code=${safe.code} subcode=${safe.subcode ?? '?'} type=${safe.type ?? '?'} fbtrace=${safe.fbtrace ?? '?'}${metaMessage ? ` msg="${metaMessage.slice(0, 200)}"` : ''}`
      : (err instanceof Error ? err.message : String(err)).slice(0, 500);
    const failure = classifyMetaSendError({ httpStatus: safe.httpStatus, code: safe.code, subcode: safe.subcode, message: metaMessage });
    return { errorMessage, failure };
  }

  /* ── Bloqueio de envio (Redis): evita gastar a chave de IA do cliente com respostas que a Meta vai recusar ── */

  private async setSendBlock(accountId: string, failure: SendFailure): Promise<void> {
    try {
      await this.redis.set(sendBlockKey(accountId), describeFailure(failure), 'EX', SEND_BLOCK_TTL_SECONDS);
      await this.redis.del(healthKey(accountId));
    } catch (err) {
      this.logger.warn(`Não foi possível registrar o bloqueio de envio do número ${accountId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async clearSendBlock(accountId: string): Promise<void> {
    try {
      await this.redis.del(sendBlockKey(accountId), healthKey(accountId));
    } catch { /* sem Redis o bloqueio simplesmente expira */ }
  }

  private async sendBlockReason(accountId: string): Promise<string | null> {
    try {
      return await this.redis.get(sendBlockKey(accountId));
    } catch {
      return null;
    }
  }

  /* ── Histórico enviado ao agente ── */

  /**
   * Mensagens anteriores desta conversa, em ordem. Respostas que não chegaram ao cliente
   * ficam de fora: o agente não pode achar que disse algo que o cliente nunca viu.
   */
  private async conversationHistory(tenantId: string, conversationId: string, currentProviderMessageId: string): Promise<ChatMessageDto[]> {
    const rows = await this.db
      .select({ direction: messages.direction, status: messages.status, content: messages.content, providerMessageId: messages.providerMessageId })
      .from(messages)
      .where(and(eq(messages.tenantId, tenantId), eq(messages.conversationId, conversationId)))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(HISTORY_MESSAGES + 1);

    const turns: ChatMessageDto[] = [];
    let chars = 0;
    for (const m of rows) {
      if (m.providerMessageId === currentProviderMessageId) continue;
      if (m.direction === 'outbound' && !(DELIVERED_STATUSES as readonly string[]).includes(m.status)) continue;
      const content = historyText(m.content).trim();
      if (!content) continue;
      if (turns.length >= HISTORY_MESSAGES || chars + content.length > HISTORY_MAX_CHARS) break;
      chars += content.length;
      turns.push({ role: m.direction === 'inbound' ? 'user' : 'assistant', content });
    }
    return turns.reverse();
  }

  /* ── Atendimento humano ── */

  /**
   * A IA não conseguiu responder: a conversa para de chamar a IA e fica aguardando um atendente,
   * com o motivo. Registra a passagem (auditoria, webhook) só na primeira vez.
   */
  async handOffToHuman(tenantId: string, conversationId: string, reason: string): Promise<void> {
    const now = new Date();
    const paused = await this.db
      .update(conversations)
      .set({ status: 'waiting_human', aiPausedAt: now, updatedAt: now })
      .where(and(
        eq(conversations.id, conversationId),
        eq(conversations.tenantId, tenantId),
        isNull(conversations.aiPausedAt),
        ne(conversations.status, 'resolved'),
      ))
      .returning({ id: conversations.id });
    if (paused.length === 0) return; // já estava com um atendente (ou encerrada)

    await this.db.insert(humanHandoffs).values({ conversationId, tenantId, status: 'active', reason });
    await this.auditService.log({
      tenantId,
      action: 'conversation.handoff_automatic',
      resourceType: 'conversation',
      resourceId: conversationId,
      metadata: { channel: 'whatsapp', reason },
    });
    void this.webhooks.emit(tenantId, 'conversation.handoff', { conversationId, automatic: true, reason });
    this.logger.warn(`Conversa ${conversationId} passada para atendimento humano: ${reason}`);
  }

  /** Última tentativa da fila falhou: a mensagem do cliente não pode ficar sem ninguém ver. */
  async handOffUnanswered(data: WhatsappInboundJobData): Promise<void> {
    const [log] = await this.db
      .select({ tenantId: whatsappMessageLogs.tenantId, conversationId: whatsappMessageLogs.conversationId })
      .from(whatsappMessageLogs)
      .where(and(eq(whatsappMessageLogs.idempotencyKey, data.message.id), eq(whatsappMessageLogs.direction, 'inbound')))
      .limit(1);
    if (!log?.conversationId) return;
    await this.handOffToHuman(log.tenantId, log.conversationId, 'O agente não conseguiu responder depois de 3 tentativas. Responda o cliente por aqui.');
  }

  /**
   * Resposta de um atendente (tela Conversas) enviada ao cliente pelo WhatsApp.
   * Pausa a IA da conversa. A mensagem fica registrada mesmo se a Meta recusar.
   */
  async sendHumanReply(
    tenantId: string,
    conversationId: string,
    text: string,
    userId: string,
    options: { retriedFrom?: string } = {},
  ): Promise<typeof messages.$inferSelect> {
    const [conv] = await this.db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
      .limit(1);
    if (!conv) throw new NotFoundException('Conversa não encontrada.');
    if (conv.channel !== 'whatsapp') throw new BadRequestException('Esta conversa não é do WhatsApp.');

    // Número que recebeu o cliente nesta conversa.
    const [lastInbound] = await this.db
      .select({ accountId: whatsappMessageLogs.accountId, from: whatsappMessageLogs.from, createdAt: whatsappMessageLogs.createdAt })
      .from(whatsappMessageLogs)
      .where(and(
        eq(whatsappMessageLogs.tenantId, tenantId),
        eq(whatsappMessageLogs.conversationId, conversationId),
        eq(whatsappMessageLogs.direction, 'inbound'),
      ))
      .orderBy(desc(whatsappMessageLogs.createdAt))
      .limit(1);
    if (!lastInbound?.accountId || !lastInbound.from) {
      throw new ConflictException({ error: 'WHATSAPP_NUMBER_UNKNOWN', message: 'Não foi possível identificar o número desta conversa.' });
    }
    const account = await this.getAccount(tenantId, lastInbound.accountId);
    await this.assertAccountUsable(tenantId, account.id);
    if (account.status !== 'connected') {
      throw new ConflictException({ error: 'WHATSAPP_NOT_CONNECTED', message: 'O número do WhatsApp não está conectado. Reconecte na tela WhatsApp.' });
    }
    if (Date.now() - lastInbound.createdAt.getTime() > SERVICE_WINDOW_MS) {
      throw new UnprocessableEntityException({
        error: 'WHATSAPP_WINDOW_CLOSED',
        message: 'Passaram mais de 24 horas desde a última mensagem do cliente. A Meta só permite enviar um modelo de mensagem aprovado; nada foi enviado.',
      });
    }

    const now = new Date();
    await this.db
      .update(conversations)
      .set({
        aiPausedAt: conv.aiPausedAt ?? now,
        assignedToUserId: conv.assignedToUserId ?? userId,
        status: conv.status === 'resolved' ? 'resolved' : 'in_progress',
        lastMessageAt: now,
        updatedAt: now,
      })
      .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)));

    const id = createId();
    await this.db.insert(whatsappMessageLogs).values({
      id,
      tenantId,
      accountId: account.id,
      direction: 'outbound',
      status: 'pending',
      to: lastInbound.from,
      messageType: 'text',
      content: { text },
      conversationId,
      contactId: conv.contactId,
      idempotencyKey: `human-${id}`,
    });
    await this.db.insert(messages).values({
      id,
      conversationId,
      tenantId,
      direction: 'outbound',
      status: 'pending',
      content: { text },
      sentByUserId: userId,
      isAiGenerated: false,
      retriedFrom: options.retriedFrom ?? null,
    });

    try {
      const providerMsgId = await this.postText(account, lastInbound.from, text);
      await this.db.update(whatsappMessageLogs)
        .set({ status: 'sent', providerMessageId: providerMsgId, sentAt: new Date() })
        .where(eq(whatsappMessageLogs.id, id));
      const [sent] = await this.db.update(messages)
        .set({ status: 'sent', providerMessageId: providerMsgId, sentAt: new Date() })
        .where(eq(messages.id, id))
        .returning();
      await this.clearSendBlock(account.id);
      return sent!;
    } catch (err) {
      const { errorMessage, failure } = this.describeSendError(err);
      this.logger.error(`Human reply send failed account=${account.id} conversation=${conversationId}: ${errorMessage}`);
      await this.db.update(whatsappMessageLogs)
        .set({ status: 'failed', errorMessage, errorCode: failure.code?.toString() ?? null, failedAt: new Date() })
        .where(eq(whatsappMessageLogs.id, id));
      await this.db.update(messages)
        .set({ status: 'failed', failedAt: new Date(), failureReason: describeFailure(failure) })
        .where(eq(messages.id, id));
      await this.handleApiError(err, account.id, tenantId);
      if (failure.kind === 'permanent') await this.setSendBlock(account.id, failure);
      throw new BadGatewayException({ error: 'WHATSAPP_SEND_FAILED', message: `A mensagem não foi entregue. ${describeFailure(failure)}` });
    }
  }

  /** Reenvia uma resposta que não chegou ao cliente (nova mensagem ligada à original). */
  async resendMessage(tenantId: string, conversationId: string, messageId: string, userId: string): Promise<typeof messages.$inferSelect> {
    const [original] = await this.db
      .select()
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.tenantId, tenantId), eq(messages.conversationId, conversationId)))
      .limit(1);
    if (!original) throw new NotFoundException('Mensagem não encontrada.');
    if (original.direction !== 'outbound' || original.status !== 'failed') {
      throw new BadRequestException('Só é possível reenviar mensagens que não foram entregues.');
    }
    const [again] = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.tenantId, tenantId), eq(messages.retriedFrom, messageId), inArray(messages.status, ['pending', ...DELIVERED_STATUSES])))
      .limit(1);
    if (again) throw new ConflictException({ error: 'ALREADY_RESENT', message: 'Esta mensagem já foi reenviada.' });

    const sent = await this.sendHumanReply(tenantId, conversationId, historyText(original.content), userId, { retriedFrom: messageId });
    await this.auditService.log({
      tenantId,
      userId,
      action: 'conversation.message_resent',
      resourceType: 'message',
      resourceId: sent.id,
      metadata: { conversationId, retriedFrom: messageId },
    });
    return sent;
  }

  /* ── Situação de envio do número ── */

  /**
   * Recebimento e envio separados: o número pode receber normalmente e a Meta recusar o envio
   * (pagamento, nome de exibição, token...). Consulta a Meta no máximo a cada 10 minutos.
   */
  async getSendHealth(tenantId: string, accountId: string, refresh = false): Promise<WhatsappSendHealth> {
    const account = await this.getAccount(tenantId, accountId);

    let meta: MetaHealth | null = null;
    let cached: string | null = null;
    if (!refresh) {
      try { cached = await this.redis.get(healthKey(account.id)); } catch { cached = null; }
    }
    if (cached) {
      meta = JSON.parse(cached) as MetaHealth;
    } else {
      meta = await this.fetchMetaHealth(account);
      if (meta) {
        try { await this.redis.set(healthKey(account.id), JSON.stringify(meta), 'EX', HEALTH_TTL_SECONDS); } catch { /* só cache */ }
        // A Meta liberou o envio: a próxima mensagem volta a chamar a IA.
        if (refresh && meta.can === 'AVAILABLE') {
          try { await this.redis.del(sendBlockKey(account.id)); } catch { /* expira sozinho */ }
        }
      }
    }

    const outbound = and(
      eq(whatsappMessageLogs.tenantId, tenantId),
      eq(whatsappMessageLogs.accountId, account.id),
      eq(whatsappMessageLogs.direction, 'outbound'),
    );
    const [lastSuccess] = await this.db
      .select({ at: whatsappMessageLogs.createdAt })
      .from(whatsappMessageLogs)
      .where(and(outbound, inArray(whatsappMessageLogs.status, [...DELIVERED_STATUSES])))
      .orderBy(desc(whatsappMessageLogs.createdAt))
      .limit(1);
    const failedRows = await this.db
      .select({ at: whatsappMessageLogs.createdAt, code: whatsappMessageLogs.errorCode, message: whatsappMessageLogs.errorMessage })
      .from(whatsappMessageLogs)
      .where(and(outbound, eq(whatsappMessageLogs.status, 'failed'), lastSuccess ? gt(whatsappMessageLogs.createdAt, lastSuccess.at) : undefined))
      .orderBy(desc(whatsappMessageLogs.createdAt))
      .limit(500);
    const [lastInbound] = await this.db
      .select({ at: whatsappMessageLogs.createdAt })
      .from(whatsappMessageLogs)
      .where(and(eq(whatsappMessageLogs.tenantId, tenantId), eq(whatsappMessageLogs.accountId, account.id), eq(whatsappMessageLogs.direction, 'inbound')))
      .orderBy(desc(whatsappMessageLogs.createdAt))
      .limit(1);

    const last = failedRows[0];
    let lastFailure: { at: Date; failure: SendFailure } | null = null;
    if (last) {
      const metaMsg = /msg="([^"]*)"/.exec(last.message ?? '')?.[1];
      const code = last.code ? Number(last.code) : undefined;
      lastFailure = {
        at: last.at,
        failure: classifyMetaSendError({ code, message: metaMsg ?? last.message ?? undefined, httpStatus: code ? 400 : undefined }),
      };
    }

    const reasons = [...(meta?.reasons ?? [])];
    if (lastFailure?.failure.kind === 'permanent' && !reasons.some((r) => r.message === lastFailure!.failure.reason)) {
      reasons.unshift({ message: lastFailure.failure.reason, action: lastFailure.failure.action, code: lastFailure.failure.code });
    }
    const blockedBy = await this.sendBlockReason(account.id);

    let send: WhatsappSendHealth['send'] = 'unknown';
    if (meta?.can === 'BLOCKED' || blockedBy || lastFailure?.failure.kind === 'permanent') send = 'blocked';
    else if (meta?.can === 'LIMITED') send = 'limited';
    else if (meta?.can === 'AVAILABLE') send = 'available';

    return {
      send,
      reasons,
      lastInboundAt: lastInbound?.at ?? null,
      lastSuccessAt: lastSuccess?.at ?? null,
      lastFailure: lastFailure ? { at: lastFailure.at, message: describeFailure(lastFailure.failure) } : null,
      failedSinceLastSuccess: failedRows.length,
      checkedAt: new Date(),
      ...(meta ? {} : { metaUnavailable: true }),
    };
  }

  /** health_status do número na Meta (só leitura), traduzido. Erros de chamada de voz são ignorados. */
  private async fetchMetaHealth(account: WhatsappAccount): Promise<MetaHealth | null> {
    type Entity = { can_send_message?: string; errors?: Array<{ error_code?: number; error_description?: string; possible_solution?: string }> };
    try {
      const resp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/${account.phoneNumberId}`, {
          params: { access_token: this.decryptToken(account), fields: 'health_status,name_status' },
        }),
      );
      const data = resp.data as { health_status?: { can_send_message?: string; entities?: Entity[] }; name_status?: string };
      const reasons: WhatsappSendHealth['reasons'] = [];
      for (const entity of data.health_status?.entities ?? []) {
        if (entity.can_send_message === 'AVAILABLE') continue;
        for (const e of entity.errors ?? []) {
          if (!e.error_code || isCallingOnlyError(e.error_code)) continue;
          const known = classifyMetaSendError({ code: e.error_code, httpStatus: 400 });
          const translated = !known.reason.startsWith('A Meta recusou o envio (código');
          reasons.push({
            code: e.error_code,
            message: translated ? known.reason : (e.error_description ?? `Código ${e.error_code}`),
            ...(translated ? (known.action ? { action: known.action } : {}) : (e.possible_solution ? { action: e.possible_solution } : {})),
          });
        }
      }
      if (data.name_status && !['APPROVED', 'AVAILABLE_WITHOUT_REVIEW'].includes(data.name_status)) {
        reasons.push({
          message: data.name_status === 'DECLINED'
            ? 'A Meta recusou o nome de exibição do número.'
            : 'O nome de exibição ainda não foi aprovado pela Meta; até lá o número envia poucas mensagens por dia.',
          action: 'Envie ou corrija o nome em WhatsApp Manager → Números de telefone → Nome de exibição.',
        });
      }
      return { can: data.health_status?.can_send_message, reasons };
    } catch (err) {
      const e = this.extractMetaError(err);
      this.logger.warn(`Consulta de saúde do número ${account.id} falhou: code=${e.code ?? '?'} http=${e.httpStatus ?? '?'}`);
      return null;
    }
  }

  // ─── Webhook ─────────────────────────────────────────────────────────────────

  verifyWebhook(mode: string, challenge: string, token: string): string {
    if (mode !== 'subscribe') throw new BadRequestException('Invalid mode');
    const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    if (!expected || token !== expected) {
      throw new UnauthorizedException('Invalid verify token');
    }
    return challenge;
  }

  /** GET do webhook exclusivo de um número: confere o token de verificação daquele número. */
  async verifyAccountWebhook(accountId: string, mode: string, challenge: string, token: string): Promise<string> {
    if (mode !== 'subscribe') throw new BadRequestException('Invalid mode');
    const [account] = await this.db
      .select({ verifyToken: whatsappAccounts.verifyToken })
      .from(whatsappAccounts)
      .where(and(eq(whatsappAccounts.id, accountId), isNull(whatsappAccounts.deletedAt)))
      .limit(1);
    const expected = account?.verifyToken ?? '';
    if (!account || !token || token.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
      throw new UnauthorizedException('Invalid verify token');
    }
    return challenge;
  }

  /** POST do webhook exclusivo: assinatura obrigatória com o App Secret do cliente; só aceita eventos do próprio número. */
  async handleAccountWebhook(accountId: string, payload: unknown, signature: string | undefined, rawBody: Buffer): Promise<void> {
    const [account] = await this.db
      .select()
      .from(whatsappAccounts)
      .where(and(eq(whatsappAccounts.id, accountId), isNull(whatsappAccounts.deletedAt)))
      .limit(1);
    const secret = account?.appSecret ? this.encryptionService.tryDecrypt(account.appSecret) : null;
    if (!account || !secret) throw new UnauthorizedException('Webhook desconhecido');
    this.assertSignature(secret, signature, rawBody);
    await this.dispatchWebhookPayload(payload, account.phoneNumberId!);
  }

  private assertSignature(appSecret: string, signature: string | undefined, rawBody: Buffer): void {
    if (!signature) throw new UnauthorizedException('Missing webhook signature');
    const expected = `sha256=${this.encryptionService.hmacSha256(appSecret, rawBody)}`;
    if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      this.logger.warn('Webhook signature mismatch — request rejected');
      throw new UnauthorizedException('Invalid webhook signature');
    }
  }

  /** Webhook global (app Meta da Walletz / Embedded Signup). */
  async handleWebhookEvent(
    payload: unknown,
    signature: string | undefined,
    rawBody: Buffer,
  ): Promise<void> {
    const appSecret = process.env.META_APP_SECRET;
    if (appSecret) {
      this.assertSignature(appSecret, signature, rawBody);
    } else if (process.env.NODE_ENV === 'production') {
      // Sem App Secret não há como saber se o evento veio da Meta.
      throw new UnauthorizedException('Webhook global desativado (META_APP_SECRET não configurado)');
    }
    await this.dispatchWebhookPayload(payload);
  }

  private async dispatchWebhookPayload(payload: unknown, onlyPhoneNumberId?: string): Promise<void> {
    const body = payload as WebhookPayload;

    if (body.object !== 'whatsapp_business_account') return;

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field !== 'messages') continue;
        const value = change.value;

        const phoneNumberId = value.metadata?.phone_number_id;
        if (onlyPhoneNumberId && phoneNumberId !== onlyPhoneNumberId) continue;
        for (const message of value.messages ?? []) {
          if (!phoneNumberId || !message.id) {
            this.logger.warn('Evento WhatsApp sem phone_number_id ou message.id — descartado');
            continue;
          }
          // ACK à Meta só depois de aceitar o evento na fila Redis persistente.
          const jobId = `wa-${crypto.createHash('sha256').update(`${phoneNumberId}:${message.id}`).digest('hex')}`;
          await this.inboundQueue.add(
            'inbound-message',
            { phoneNumberId, message, waContact: value.contacts?.find((c: WaContact) => c.wa_id === message.from) ?? value.contacts?.[0] },
            {
              jobId,
              attempts: 3,
              backoff: { type: 'exponential', delay: 3000 },
              removeOnComplete: { age: 30 * 24 * 3600, count: 100_000 },
              removeOnFail: { age: 30 * 24 * 3600, count: 100_000 },
            },
          );
          this.logger.log(`WhatsApp inbound enfileirado: ${jobId.slice(0, 20)}`);
        }

        for (const status of value.statuses ?? []) {
          await this.processStatusUpdate(status);
        }
      }
    }
  }

  /** Executado pelo consumidor BullMQ; erros transitórios provocam retry automático. */
  async processQueuedInbound(data: WhatsappInboundJobData): Promise<void> {
    await this.processInboundMessage(data.phoneNumberId, data.message, data.waContact);
  }

  private async processInboundMessage(
    phoneNumberId: string | undefined,
    message: WaMessage,
    waContact: WaContact | undefined,
  ): Promise<void> {
    if (!phoneNumberId) return;

    // For meta_cloud accounts, phoneNumberId is the Meta phone number ID.
    // For whatsapp_web accounts, phoneNumberId is the account UUID (from routeInboundFromGateway fallback).
    const [byPhoneNumId] = await this.db
      .select()
      .from(whatsappAccounts)
      .where(and(eq(whatsappAccounts.phoneNumberId, phoneNumberId), isNull(whatsappAccounts.deletedAt)))
      .limit(1);

    const [byAccountId] = byPhoneNumId ? [byPhoneNumId] : await this.db
      .select()
      .from(whatsappAccounts)
      .where(and(eq(whatsappAccounts.id, phoneNumberId), isNull(whatsappAccounts.deletedAt)))
      .limit(1);

    const account = byPhoneNumId ?? byAccountId;

    if (!account || account.deletedAt) {
      this.logger.warn(`No account found for phoneNumberId: ${phoneNumberId}`);
      return;
    }

    const tenantId = account.tenantId;
    const content = this.extractMessageContent(message);

    // Normalize phone: Meta sends without '+', E.164 needs '+'
    const normalizedPhone = message.from.startsWith('+') ? message.from : `+${message.from}`;

    // ── Store raw log (idempotent on provider message ID) ──
    const [logEntry] = await this.db.insert(whatsappMessageLogs).values({
      tenantId,
      accountId: account.id,
      direction: 'inbound',
      status: 'delivered',
      providerMessageId: message.id,
      from: normalizedPhone,
      messageType: message.type,
      content,
      idempotencyKey: message.id,
    }).onConflictDoNothing().returning({ id: whatsappMessageLogs.id });

    if (!logEntry) {
      this.logger.log(`Duplicate inbound message ${message.id}, skipping`);
      return;
    }

    this.logger.log(`Inbound message from ${normalizedPhone} (${message.type})`);

    // ── Find or create contact ──
    const contactId = await this.findOrCreateContact(tenantId, normalizedPhone, waContact);

    // ── Find or create conversation ──
    const [existingConv] = await this.db
      .select()
      .from(conversations)
      .where(and(
        eq(conversations.tenantId, tenantId),
        eq(conversations.contactId, contactId),
        eq(conversations.channel, 'whatsapp'),
        ne(conversations.status, 'resolved'),
      ))
      .orderBy(desc(conversations.createdAt))
      .limit(1);

    let conversationId: string;

    if (existingConv) {
      conversationId = existingConv.id;
      await this.db
        .update(conversations)
        // Com um atendente (IA pausada), a conversa continua "aguardando atendente"/"em atendimento".
        .set({ lastMessageAt: new Date(), status: existingConv.aiPausedAt ? existingConv.status : 'open', updatedAt: new Date() })
        .where(eq(conversations.id, conversationId));
    } else {
      const [newConv] = await this.db
        .insert(conversations)
        .values({
          tenantId,
          contactId,
          channel: 'whatsapp',
          channelConversationId: normalizedPhone,
          status: 'open',
          lastMessageAt: new Date(),
        })
        .returning();
      conversationId = newConv!.id;
      void this.webhooks.emit(tenantId, 'conversation.created', { conversationId, channel: 'whatsapp', contactId });
    }

    // ── Insert inbound message into messages table ──
    void this.webhooks.emit(tenantId, 'message.received', {
      conversationId,
      channel: 'whatsapp',
      contactId,
      text: message.type === 'text' ? message.text?.body ?? '' : null,
      messageType: message.type,
    });
    await this.db.insert(messages).values({
      conversationId,
      tenantId,
      direction: 'inbound',
      status: 'delivered',
      providerMessageId: message.id,
      content,
      isAiGenerated: false,
    }).onConflictDoNothing();

    // ── Update whatsapp_message_logs with conversationId + contactId ──
    await this.db
      .update(whatsappMessageLogs)
      .set({ conversationId, contactId })
      .where(eq(whatsappMessageLogs.idempotencyKey, message.id));

    // ── Opt-out handling: STOP keywords trigger suppression + confirmation ──
    if (message.type === 'text' && message.text?.body && isOptOutMessage(message.text.body)) {
      await this.handleOptOut(tenantId, account, normalizedPhone, contactId);
      return;
    }

    // ── Trigger AI response if conversation is not paused ──
    const conv = existingConv ?? (await this.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1)
      .then((r) => r[0]));

    if (conv?.aiPausedAt) {
      this.logger.log(`AI is paused for conversation ${conversationId}, skipping response`);
      return;
    }

    // Only respond to text messages
    if (message.type !== 'text' || !message.text?.body) return;

    await this.triggerAiResponse(account, conversationId, contactId, normalizedPhone, message.text.body, tenantId, message.id);
  }

  private async handleOptOut(
    tenantId: string,
    account: WhatsappAccount,
    normalizedPhone: string,
    contactId: string,
  ): Promise<void> {
    this.logger.log(`Opt-out received from ${normalizedPhone}`);

    // Add to suppressions (idempotent)
    await this.db
      .insert(suppressions)
      .values({
        tenantId,
        channel: 'whatsapp',
        value: normalizedPhone,
        normalizedValue: normalizedPhone,
        reason: 'user_requested_stop',
      })
      .onConflictDoNothing();

    // Revoke all whatsapp marketing consents for this contact
    await this.db
      .update(consents)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(
        and(
          eq(consents.contactId, contactId),
          eq(consents.tenantId, tenantId),
          eq(consents.channel, 'whatsapp'),
        ),
      );

    // Send opt-out confirmation (best-effort)
    const confirmText =
      'Você foi removido com sucesso das nossas comunicações de marketing. ' +
      'Não enviaremos mais mensagens promocionais. ' +
      'Se precisar de suporte, responda qualquer coisa a esta mensagem.';

    const bearerToken = this.decryptToken(account);
    await firstValueFrom(
      this.httpService.post(
        `${META_GRAPH_URL}/${account.phoneNumberId}/messages`,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: normalizedPhone,
          type: 'text',
          text: { preview_url: false, body: confirmText },
        },
        { headers: { Authorization: `Bearer ${bearerToken}` } },
      ),
    ).catch((e) => this.logger.warn(`Opt-out confirmation send failed: ${e}`));

    await this.auditService.log({
      action: 'whatsapp.opt_out',
      resourceType: 'contact',
      resourceId: contactId,
      tenantId,
      metadata: { phone: normalizedPhone },
    });
  }

  private async findOrCreateContact(
    tenantId: string,
    normalizedPhone: string,
    waContact: WaContact | undefined,
  ): Promise<string> {
    const [identity] = await this.db
      .select({ contactId: contactIdentities.contactId })
      .from(contactIdentities)
      .where(and(
        eq(contactIdentities.tenantId, tenantId),
        eq(contactIdentities.channel, 'whatsapp'),
        eq(contactIdentities.normalizedValue, normalizedPhone),
      ))
      .limit(1);

    if (identity) return identity.contactId;

    const name = waContact?.profile?.name ?? '';
    const [firstName, ...rest] = name.split(' ');

    const [newContact] = await this.db
      .insert(contacts)
      .values({
        tenantId,
        firstName: firstName || null,
        lastName: rest.length > 0 ? rest.join(' ') : null,
        origin: 'whatsapp_inbound',
      })
      .returning();

    await this.db.insert(contactIdentities).values({
      contactId: newContact!.id,
      tenantId,
      channel: 'whatsapp',
      value: normalizedPhone,
      normalizedValue: normalizedPhone,
      isVerified: true,
    });

    return newContact!.id;
  }

  private async triggerAiResponse(
    account: WhatsappAccount,
    conversationId: string,
    contactId: string,
    to: string,
    userMessage: string,
    tenantId: string,
    inboundMessageId: string,
  ): Promise<void> {
    const blocked = await this.planLimits.usageBlock(tenantId, {
      feature: 'whatsapp',
      item: { resource: 'whatsappNumbers', id: account.id },
    });
    if (blocked) {
      this.logger.warn(`Agente não respondeu no número ${account.id}: ${blocked.message}`);
      throw new Error(`WhatsApp bloqueado pelo plano: ${blocked.message}`);
    }
    const allowedAgents = await this.planLimits.allowedIds(tenantId, 'agents');
    const allCandidates = await this.db
      .select({ id: agents.id, status: agents.status })
      .from(agents)
      .where(and(
        eq(agents.tenantId, tenantId),
        isNull(agents.deletedAt),
        ne(agents.status, 'archived'),
      ));
    if (account.agentId && allCandidates.some((a) => a.id === account.agentId) && !allowedAgents.has(account.agentId)) {
      this.logger.warn(`Agente ${account.agentId} do número ${account.id} está acima do limite do plano; sem resposta`);
      throw new Error(`Agente ${account.agentId} bloqueado pelo plano`);
    }
    const candidates = allCandidates.filter((a) => allowedAgents.has(a.id));
    const agent =
      (account.agentId ? candidates.find((a) => a.id === account.agentId) : undefined) ??
      candidates.find((a) => a.status === 'published');

    if (!agent) {
      this.logger.warn(`No published agent found for tenant ${tenantId}`);
      throw new Error(`Nenhum agente publicado para o tenant ${tenantId}`);
    }
    if (agent.status !== 'published') {
      throw new Error(`Agente ${agent.id} não publicado (status=${agent.status})`);
    }

    // A Meta acabou de recusar envios deste número: não gasta a chave de IA do cliente.
    const blockedReason = await this.sendBlockReason(account.id);
    if (blockedReason) {
      await this.handOffToHuman(tenantId, conversationId, `A resposta automática não foi gerada porque a Meta está recusando o envio. ${blockedReason}`);
      return;
    }

    // Se a Meta falhou após a IA gerar a resposta, reenvie o texto persistido.
    const [savedReply] = await this.db.select().from(whatsappMessageLogs)
      .where(and(
        eq(whatsappMessageLogs.tenantId, tenantId),
        eq(whatsappMessageLogs.idempotencyKey, `ai-in-${inboundMessageId}`),
      )).limit(1);
    if (savedReply && ['sent', 'delivered', 'read'].includes(savedReply.status)) return;
    const cachedText = savedReply && savedReply.content && typeof savedReply.content === 'object'
      ? (savedReply.content as Record<string, unknown>)['text']
      : null;
    if (typeof cachedText === 'string' && cachedText.trim()) {
      try {
        await this.sendAiReply(
          account, to, cachedText, conversationId, contactId, agent.id,
          `retry-${inboundMessageId}`, inboundMessageId,
        );
      } catch (err) {
        if (!(err instanceof WhatsappSendError)) throw err;
        await this.handOffToHuman(tenantId, conversationId, `A resposta do agente não foi entregue. ${err.message}`);
        return;
      }
      this.logger.log(`WhatsApp response restored from previous attempt inbound=${inboundMessageId}`);
      return;
    }

    try {
      // O agente precisa do que já foi dito para continuar a conversa (pedido, horário combinado...).
      const history = await this.conversationHistory(tenantId, conversationId, inboundMessageId);
      const result = await this.labService.chat(
        { agentId: agent.id, message: userMessage, history },
        tenantId,
        { conversationId, contactId },
      );

      if (!result.reply?.trim()) throw new Error(`Provedor de IA retornou resposta vazia (agent=${agent.id}, trace=${result.traceId})`);

      await this.sendAiReply(
        account,
        to,
        result.reply,
        conversationId,
        contactId,
        agent.id,
        result.traceId,
        inboundMessageId,
      );

      void this.webhooks.emit(tenantId, 'message.replied', {
        conversationId,
        channel: 'whatsapp',
        agentId: agent.id,
        text: result.reply,
      });
      this.logger.log(`AI reply sent for conversation ${conversationId} (trace: ${result.traceId})`);
    } catch (err) {
      // Recusa permanente da Meta: novas tentativas não resolvem; um atendente precisa ver.
      if (err instanceof WhatsappSendError) {
        await this.handOffToHuman(tenantId, conversationId, `A resposta do agente não foi entregue. ${err.message}`);
        return;
      }
      const response = typeof (err as { getResponse?: () => unknown }).getResponse === 'function'
        ? (err as { getResponse: () => unknown }).getResponse()
        : null;
      const errorCode = typeof response === 'object' && response !== null
        ? (response as { error?: string }).error
        : undefined;
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `AI pipeline failed [${errorCode ?? 'UNKNOWN'}] tenant=${tenantId} agent=${agent.id} conv=${conversationId}: ${msg}`,
      );
      const isConfigError = errorCode === 'AI_PROVIDER_NOT_CONFIGURED'
        || errorCode === 'AI_PROVIDER_INVALID_KEY'
        || errorCode === 'AI_PROVIDER_BILLING';
      if (isConfigError) {
        const isoDay = new Date().toISOString().slice(0, 10);
        await this.sendAiFallback(
          account, to, conversationId, contactId,
          `fallback-${errorCode}-${conversationId}-${isoDay}`,
        );
      }
      // Falhas não podem virar jobs "concluídos": BullMQ registra e tentará novamente.
      throw err;
    }
  }

  /** Envia mensagem de fallback ao contato quando o pipeline de IA falha com erro permanente de configuração.
   *  Idempotente: um envio por conversationId por erro por dia. */
  private async sendAiFallback(
    account: WhatsappAccount,
    to: string,
    conversationId: string,
    contactId: string,
    idempotencyKey: string,
  ): Promise<void> {
    const [dup] = await this.db
      .select({ id: whatsappMessageLogs.id })
      .from(whatsappMessageLogs)
      .where(and(
        eq(whatsappMessageLogs.tenantId, account.tenantId),
        eq(whatsappMessageLogs.idempotencyKey, idempotencyKey),
      ))
      .limit(1);
    if (dup) return;

    const text = 'Olá! No momento não estou disponível para responder automaticamente. Por favor, tente novamente em breve ou entre em contato por outro canal.';
    const logId = createId();

    await this.db.insert(whatsappMessageLogs).values({
      id: logId,
      tenantId: account.tenantId,
      accountId: account.id,
      direction: 'outbound',
      status: 'pending',
      to,
      messageType: 'text',
      content: { text },
      conversationId,
      contactId,
      idempotencyKey,
    });

    try {
      const providerMsgId = await this.postText(account, to, text);
      await this.db
        .update(whatsappMessageLogs)
        .set({ status: 'sent', providerMessageId: providerMsgId, sentAt: new Date() })
        .where(eq(whatsappMessageLogs.id, logId));
    } catch (e) {
      this.logger.warn(`AI fallback message send failed: ${e}`);
      await this.db
        .update(whatsappMessageLogs)
        .set({ status: 'failed', errorMessage: String(e), failedAt: new Date() })
        .where(eq(whatsappMessageLogs.id, logId));
    }
  }

  private async processStatusUpdate(status: WaStatusUpdate): Promise<void> {
    const updateData: Record<string, unknown> = {};

    if (status.status === 'sent') updateData['sentAt'] = new Date(Number(status.timestamp) * 1000);
    else if (status.status === 'delivered') updateData['deliveredAt'] = new Date(Number(status.timestamp) * 1000);
    else if (status.status === 'read') updateData['readAt'] = new Date(Number(status.timestamp) * 1000);
    else if (status.status === 'failed') {
      updateData['failedAt'] = new Date();
      updateData['errorCode'] = status.errors?.[0]?.code?.toString() ?? '';
      updateData['errorMessage'] = status.errors?.[0]?.title ?? '';
    }

    if (!status.status) return;

    const safeStatus = status.status as 'pending' | 'sent' | 'delivered' | 'read' | 'failed';
    await this.db
      .update(whatsappMessageLogs)
      .set({ status: safeStatus, ...updateData as Record<string, Date | string | null> })
      .where(eq(whatsappMessageLogs.providerMessageId, status.id));
  }

  // ─── Templates ───────────────────────────────────────────────────────────────

  async syncTemplates(accountId: string, tenantId: string): Promise<void> {
    await this.assertAccountUsable(tenantId, accountId);
    const [account] = await this.db
      .select()
      .from(whatsappAccounts)
      .where(and(eq(whatsappAccounts.id, accountId), eq(whatsappAccounts.tenantId, tenantId)))
      .limit(1);

    if (!account) return;

    const plainToken = this.decryptToken(account);

    try {
      const resp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/${account.wabaId}/message_templates`, {
          params: { access_token: plainToken, limit: 100 },
        }),
      );

      const data = resp.data as { data?: WaTemplate[] };
      const templates = data.data ?? [];

      for (const tpl of templates) {
        await this.db
          .insert(whatsappTemplates)
          .values({
            tenantId,
            accountId,
            templateId: tpl.id,
            name: tpl.name,
            language: tpl.language,
            category: tpl.category,
            status: tpl.status,
            components: tpl.components ?? [],
          })
          .onConflictDoUpdate({
            target: [whatsappTemplates.accountId, whatsappTemplates.templateId],
            set: { status: tpl.status, components: tpl.components ?? [], updatedAt: new Date() },
          });
      }

      await this.db
        .update(whatsappAccounts)
        .set({ lastSyncedAt: new Date() })
        .where(eq(whatsappAccounts.id, accountId));

      this.logger.log(`Synced ${templates.length} templates for account ${accountId}`);
    } catch (err) {
      this.logger.error(`Template sync error: ${err}`);
    }
  }

  async listTemplates(tenantId: string, accountId: string) {
    return this.db
      .select()
      .from(whatsappTemplates)
      .where(and(
        eq(whatsappTemplates.tenantId, tenantId),
        eq(whatsappTemplates.accountId, accountId),
      ));
  }

  async getStats(tenantId: string, accountId: string) {
    const logs = await this.db
      .select()
      .from(whatsappMessageLogs)
      .where(and(
        eq(whatsappMessageLogs.tenantId, tenantId),
        eq(whatsappMessageLogs.accountId, accountId),
      ));

    const sent = logs.filter((l) => l.direction === 'outbound').length;
    const received = logs.filter((l) => l.direction === 'inbound').length;
    const failed = logs.filter((l) => l.status === 'failed').length;

    return { sent, received, failed, total: logs.length };
  }

  // ─── Pipeline Diagnostics ────────────────────────────────────────────────────

  /** Verifica todos os pré-requisitos do pipeline WhatsApp → IA para um número. */
  async checkPipeline(tenantId: string, accountId: string): Promise<{
    ready: boolean;
    account: { status: string; hasAgent: boolean; agentId: string | null; agentStatus?: string };
    aiProvider: { configured: boolean; status?: string; provider?: string };
    webhookSubscription: { subscribed: boolean; apps: Array<{ id: string; name?: string }> };
    phoneNumberStatus?: { status?: string; qualityRating?: string; displayPhone?: string; sandbox?: boolean; error?: string };
    issues: string[];
  }> {
    const account = await this.getAccount(tenantId, accountId);
    const issues: string[] = [];

    if (account.status !== 'connected') {
      issues.push(`Conta WhatsApp com status "${account.status}". Reconecte a conta.`);
    }

    // ── Agent check ───────────────────────────────────────────────────────────
    let agentStatus: string | undefined;
    if (account.agentId) {
      const [agentRow] = await this.db
        .select({ status: agents.status, deletedAt: agents.deletedAt })
        .from(agents)
        .where(and(eq(agents.id, account.agentId), eq(agents.tenantId, tenantId)))
        .limit(1);
      if (!agentRow || agentRow.deletedAt) {
        issues.push('Agente atribuído ao número foi excluído. Atribua outro em Contas → Agente.');
      } else {
        agentStatus = agentRow.status;
        if (agentRow.status !== 'published') {
          issues.push(`Agente não está publicado (status: "${agentRow.status}"). Publique o agente no Studio.`);
        }
      }
    } else {
      const [anyAgent] = await this.db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), isNull(agents.deletedAt), ne(agents.status, 'archived')))
        .limit(1);
      if (!anyAgent) {
        issues.push('Nenhum agente encontrado. Crie e publique um agente no Studio.');
      } else {
        issues.push('Nenhum agente atribuído a este número. Use Contas → Agente no painel para atribuir.');
      }
    }

    // ── AI provider check ─────────────────────────────────────────────────────
    let aiProviderInfo: { configured: boolean; status?: string; provider?: string } = { configured: false };
    try {
      const resolved = await this.aiProviders.resolveForAgent(tenantId, account.agentId ?? null);
      aiProviderInfo = { configured: true, status: 'active', provider: resolved.provider };
    } catch (err) {
      const response = typeof (err as { getResponse?: () => unknown }).getResponse === 'function'
        ? (err as { getResponse: () => unknown }).getResponse()
        : null;
      const errorCode = (typeof response === 'object' && response !== null
        ? (response as { error?: string }).error
        : undefined) ?? 'AI_PROVIDER_NOT_CONFIGURED';
      aiProviderInfo = { configured: false, status: errorCode };
      issues.push(`Provedor de IA: ${errorCode}. Adicione uma chave de API em Configurações → Conexões de IA.`);
    }

    // ── Webhook env check (embedded-signup accounts only) ────────────────────
    if (account.credentialSource !== 'client') {
      const hasAppSecret = Boolean(process.env.META_APP_SECRET);
      if (!hasAppSecret) {
        issues.push('META_APP_SECRET não configurado no servidor. Sem ele o webhook global rejeita todas as mensagens (401). Configure a variável de ambiente.');
      }
    }

    // ── Webhook subscription check ────────────────────────────────────────────
    const { subscribedApps } = await this.getWabaSubscriptions(tenantId, accountId);
    // Note: for credentialSource='client' accounts the per-account webhook URL is used;
    // the /{WABA}/subscribed_apps endpoint may fail (subcode 2388339) which is expected.
    if (subscribedApps.length === 0 && account.credentialSource !== 'client') {
      issues.push('Nenhum app inscrito na WABA. Chame POST .../waba-subscribe ou clique em "Reinscreveu WABA" no painel.');
    }

    // ── Phone number Cloud API status check ───────────────────────────────────
    let phoneNumberStatus: { status?: string; qualityRating?: string; displayPhone?: string; sandbox?: boolean; error?: string } | undefined;
    try {
      const accessToken = this.decryptToken(account);
      const resp = await firstValueFrom(
        this.httpService.get(`${META_GRAPH_URL}/${account.phoneNumberId}`, {
          params: { access_token: accessToken, fields: 'status,quality_rating,display_phone_number,name_status,messaging_limit_tier' },
        }),
      );
      const d = resp.data as { status?: string; quality_rating?: string; display_phone_number?: string; name_status?: string; messaging_limit_tier?: string };
      const numberStatus = d.status ?? 'unknown';
      const isSandbox = numberStatus === 'SANDBOX' || numberStatus === 'PENDING';
      phoneNumberStatus = {
        status: numberStatus,
        qualityRating: d.quality_rating,
        displayPhone: d.display_phone_number,
        sandbox: isSandbox,
      };
      if (isSandbox) {
        issues.push(`Número WhatsApp em modo sandbox/pendente (status="${numberStatus}"). Complete a "Configuração da produção" (Etapa 2) no Meta Developer Console para habilitar envios reais.`);
      }
    } catch (err) {
      const e = this.extractMetaError(err);
      phoneNumberStatus = { error: `code=${e.code ?? '?'} subcode=${e.subcode ?? '?'} httpStatus=${e.httpStatus ?? '?'}` };
    }

    return {
      ready: issues.length === 0,
      account: {
        status: account.status,
        hasAgent: Boolean(account.agentId),
        agentId: account.agentId,
        agentStatus,
      },
      aiProvider: aiProviderInfo,
      webhookSubscription: { subscribed: subscribedApps.length > 0, apps: subscribedApps },
      phoneNumberStatus,
      issues,
    };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  private extractMessageContent(msg: WaMessage): Record<string, unknown> {
    if (msg.type === 'text') return { text: msg.text?.body ?? '' };
    if (msg.type === 'image') return { image: msg.image };
    if (msg.type === 'document') return { document: msg.document };
    if (msg.type === 'audio') return { audio: msg.audio };
    if (msg.type === 'video') return { video: msg.video };
    if (msg.type === 'interactive') return { interactive: msg.interactive };
    if (msg.type === 'button') return { button: msg.button };
    return { raw: msg };
  }
}

// ─── WhatsApp Webhook Types ─────────────────────────────────────────────────

interface WebhookPayload {
  object: string;
  entry: Array<{
    id: string;
    changes: Array<{
      field: string;
      value: {
        messaging_product: string;
        metadata?: { display_phone_number: string; phone_number_id: string };
        contacts?: WaContact[];
        messages?: WaMessage[];
        statuses?: WaStatusUpdate[];
      };
    }>;
  }>;
}

export interface WaContact { profile?: { name: string }; wa_id: string }

export interface WaMessage {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: unknown;
  document?: unknown;
  audio?: unknown;
  video?: unknown;
  interactive?: unknown;
  button?: unknown;
}

interface WaStatusUpdate {
  id: string;
  status: string;
  timestamp: string;
  recipient_id: string;
  errors?: Array<{ code: number; title: string }>;
}

interface WaTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  components?: unknown[];
}
