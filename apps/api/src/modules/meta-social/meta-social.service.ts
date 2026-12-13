import {
  Injectable,
  Logger,
  Inject,
  NotFoundException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { eq, and, isNull, ne, desc } from 'drizzle-orm';
import { firstValueFrom } from 'rxjs';
import * as crypto from 'crypto';
import { DRIZZLE_TOKEN, type DrizzleDB } from '../../database/database.module';
import { metaSocialAccounts, type MetaSocialAccount } from '../../database/schema/meta-social';
import { contacts, contactIdentities } from '../../database/schema/contacts';
import { conversations, messages } from '../../database/schema/conversations';
import { agents } from '../../database/schema/agents';
import { EncryptionService } from '../../shared/crypto/encryption.service';
import { LabService } from '../lab/lab.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { AuditService } from '../../shared/audit/audit.service';
import type { ConnectMetaSocialDto, SetMetaSocialAgentDto } from './dto/meta-social.dto';

const META_GRAPH_URL = 'https://graph.facebook.com/v19.0';

/** Payload normalised from either Instagram or Facebook webhook events. */
interface NormalizedInbound {
  channel: 'instagram' | 'facebook';
  /** The Meta account ID (IG account ID or FB Page ID) that received the message. */
  recipientId: string;
  /** The sender's scoped user ID (IGSID for Instagram, PSID for Facebook). */
  senderId: string;
  messageId: string;
  text: string;
  timestamp: number;
}

@Injectable()
export class MetaSocialService {
  private readonly logger = new Logger(MetaSocialService.name);

  constructor(
    @Inject(DRIZZLE_TOKEN) private readonly db: DrizzleDB,
    private readonly http: HttpService,
    private readonly config: ConfigService,
    private readonly encryption: EncryptionService,
    private readonly lab: LabService,
    private readonly webhooksService: WebhooksService,
    private readonly audit: AuditService,
  ) {}

  // ─── Webhook verification ──────────────────────────────────────────────────

  verifyChallenge(
    channel: 'instagram' | 'facebook',
    mode: string,
    token: string,
    challenge: string,
  ): string {
    const globalToken = this.config.get<string>('META_SOCIAL_VERIFY_TOKEN') ?? '';
    if (mode !== 'subscribe' || token !== globalToken) {
      this.logger.warn(`${channel} webhook verification failed: mode=${mode}`);
      throw new UnauthorizedException('Invalid verify token');
    }
    this.logger.log(`${channel} webhook verified`);
    return challenge;
  }

  // ─── Webhook event handling ────────────────────────────────────────────────

  /**
   * Processes incoming webhook POST from Meta for Instagram or Facebook.
   * Validates X-Hub-Signature-256, normalises events and processes each one.
   */
  async handleWebhook(
    channel: 'instagram' | 'facebook',
    rawBody: Buffer,
    signature: string,
    payload: unknown,
  ): Promise<void> {
    // Validate signature using the app secret
    if (!this.validateSignature(rawBody, signature)) {
      this.logger.warn(`${channel} webhook signature invalid`);
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const events = this.normalizePayload(channel, payload);
    for (const event of events) {
      try {
        await this.processInbound(event);
      } catch (err) {
        this.logger.error(`Error processing ${channel} inbound event: ${err}`);
      }
    }
  }

  private validateSignature(rawBody: Buffer, signature: string): boolean {
    const appSecret = this.config.get<string>('META_APP_SECRET') ?? '';
    if (!appSecret) return true; // skip in dev without secret configured
    const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
    try {
      return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature ?? ''));
    } catch {
      return false;
    }
  }

  /**
   * Normalises Meta webhook payload to a list of NormalizedInbound events.
   * Instagram: object="instagram", entry[].messaging[].message
   * Facebook: object="page", entry[].messaging[].message
   */
  private normalizePayload(channel: 'instagram' | 'facebook', payload: unknown): NormalizedInbound[] {
    const p = payload as Record<string, unknown>;
    const entries = Array.isArray(p['entry']) ? (p['entry'] as unknown[]) : [];
    const events: NormalizedInbound[] = [];

    for (const entry of entries) {
      const e = entry as Record<string, unknown>;
      const recipientId = String(e['id'] ?? '');
      const messaging = Array.isArray(e['messaging']) ? e['messaging'] : [];

      for (const m of messaging) {
        const msg = m as Record<string, unknown>;
        const sender = (msg['sender'] as Record<string, string> | undefined)?.id ?? '';
        const messageObj = msg['message'] as Record<string, unknown> | undefined;
        if (!messageObj) continue;

        const text = typeof messageObj['text'] === 'string' ? messageObj['text'] : '';
        if (!text.trim()) {
          this.logger.debug(`${channel} skipping empty-text message mid=${messageObj['mid']}`);
          continue;
        }

        events.push({
          channel,
          recipientId,
          senderId: sender,
          messageId: String(messageObj['mid'] ?? messageObj['id'] ?? ''),
          text,
          timestamp: typeof msg['timestamp'] === 'number' ? msg['timestamp'] : Date.now(),
        });
      }
    }

    return events;
  }

  // ─── Inbound pipeline ─────────────────────────────────────────────────────

  private async processInbound(event: NormalizedInbound): Promise<void> {
    // 1. Find the account for this recipient ID
    const account = await this.findAccountByRecipient(event.channel, event.recipientId);
    if (!account) {
      this.logger.warn(`No ${event.channel} account for recipientId=${event.recipientId}`);
      return;
    }

    const tenantId = account.tenantId;

    // 2. Deduplication: check if messageId already processed
    const dup = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.providerMessageId, event.messageId))
      .limit(1);
    if (dup.length > 0) {
      this.logger.debug(`Duplicate ${event.channel} message ${event.messageId}, skipping`);
      return;
    }

    this.logger.log(`${event.channel} inbound from=${event.senderId} mid=${event.messageId} text="${event.text.substring(0, 60)}"`);

    // 3. Update lastWebhookAt
    await this.db
      .update(metaSocialAccounts)
      .set({ lastWebhookAt: new Date(), updatedAt: new Date() })
      .where(eq(metaSocialAccounts.id, account.id));

    // 4. Find or create contact
    const contactId = await this.findOrCreateContact(tenantId, event.channel, event.senderId, account.id);

    // 5. Find or open conversation
    const conversationId = await this.findOrCreateConversation(tenantId, contactId, event.channel, event.senderId);

    // 6. Persist inbound message (deduplication guard)
    await this.db
      .insert(messages)
      .values({
        conversationId,
        tenantId,
        direction: 'inbound',
        status: 'delivered',
        providerMessageId: event.messageId,
        content: { text: event.text },
        isAiGenerated: false,
      })
      .onConflictDoNothing();

    void this.webhooksService.emit(tenantId, 'message.received', {
      conversationId,
      channel: event.channel,
      contactId,
      text: event.text,
    });

    // 7. Check if AI is paused (human handoff)
    const [conv] = await this.db
      .select({ aiPausedAt: conversations.aiPausedAt })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);

    if (conv?.aiPausedAt) {
      this.logger.log(`AI paused for ${conversationId}, skipping response`);
      return;
    }

    // 8. Trigger AI response
    await this.triggerAiResponse(account, event, conversationId, contactId, tenantId);
  }

  private async findAccountByRecipient(
    channel: 'instagram' | 'facebook',
    recipientId: string,
  ): Promise<MetaSocialAccount | null> {
    const [account] = await this.db
      .select()
      .from(metaSocialAccounts)
      .where(and(
        eq(metaSocialAccounts.channel, channel),
        eq(metaSocialAccounts.accountId, recipientId),
        eq(metaSocialAccounts.status, 'connected'),
        isNull(metaSocialAccounts.deletedAt),
      ))
      .limit(1);
    return account ?? null;
  }

  private async findOrCreateContact(
    tenantId: string,
    channel: 'instagram' | 'facebook',
    scopedUserId: string,
    _accountId: string,
  ): Promise<string> {
    const [existing] = await this.db
      .select({ contactId: contactIdentities.contactId })
      .from(contactIdentities)
      .where(and(
        eq(contactIdentities.tenantId, tenantId),
        eq(contactIdentities.channel, channel),
        eq(contactIdentities.normalizedValue, scopedUserId),
      ))
      .limit(1);

    if (existing) return existing.contactId;

    const [newContact] = await this.db
      .insert(contacts)
      .values({
        tenantId,
        origin: `${channel}_inbound`,
      })
      .returning();

    await this.db.insert(contactIdentities).values({
      contactId: newContact!.id,
      tenantId,
      channel,
      value: scopedUserId,
      normalizedValue: scopedUserId,
      isVerified: true,
    });

    return newContact!.id;
  }

  private async findOrCreateConversation(
    tenantId: string,
    contactId: string,
    channel: 'instagram' | 'facebook',
    senderId: string,
  ): Promise<string> {
    const [existing] = await this.db
      .select()
      .from(conversations)
      .where(and(
        eq(conversations.tenantId, tenantId),
        eq(conversations.contactId, contactId),
        eq(conversations.channel, channel),
        ne(conversations.status, 'resolved'),
      ))
      .orderBy(desc(conversations.createdAt))
      .limit(1);

    if (existing) {
      await this.db
        .update(conversations)
        .set({ lastMessageAt: new Date(), updatedAt: new Date() })
        .where(eq(conversations.id, existing.id));
      return existing.id;
    }

    const [newConv] = await this.db
      .insert(conversations)
      .values({
        tenantId,
        contactId,
        channel,
        channelConversationId: senderId,
        status: 'open',
        lastMessageAt: new Date(),
      })
      .returning();

    void this.webhooksService.emit(tenantId, 'conversation.created', {
      conversationId: newConv!.id,
      channel,
      contactId,
    });

    return newConv!.id;
  }

  private async triggerAiResponse(
    account: MetaSocialAccount,
    event: NormalizedInbound,
    conversationId: string,
    contactId: string,
    tenantId: string,
  ): Promise<void> {
    // Resolve agent
    const agent = await this.resolveAgent(tenantId, account.agentId);
    if (!agent) {
      this.logger.warn(`No published agent for tenant ${tenantId}`);
      return;
    }

    // Build conversation history for context
    const history = await this.buildHistory(tenantId, conversationId, event.messageId);

    try {
      const result = await this.lab.chat(
        { agentId: agent.id, message: event.text, history },
        tenantId,
        { conversationId, contactId },
      );

      if (!result.reply?.trim()) {
        this.logger.warn(`Empty AI reply for ${event.channel} conv=${conversationId}`);
        return;
      }

      // Send reply via Meta Graph API
      await this.sendReply(account, event.senderId, result.reply);

      // Persist outbound message
      await this.db
        .insert(messages)
        .values({
          conversationId,
          tenantId,
          direction: 'outbound',
          status: 'sent',
          content: { text: result.reply },
          isAiGenerated: true,
          traceId: result.traceId,
        })
        .onConflictDoNothing();

      void this.webhooksService.emit(tenantId, 'message.replied', {
        conversationId,
        channel: event.channel,
        agentId: agent.id,
        text: result.reply,
      });

      this.logger.log(`${event.channel} AI reply sent conv=${conversationId} trace=${result.traceId}`);
    } catch (err) {
      this.logger.error(`${event.channel} AI pipeline failed conv=${conversationId}: ${err}`);
      throw err;
    }
  }

  private async resolveAgent(tenantId: string, agentId: string | null | undefined): Promise<{ id: string } | null> {
    const rows = await this.db
      .select({ id: agents.id, status: agents.status })
      .from(agents)
      .where(and(
        eq(agents.tenantId, tenantId),
        isNull(agents.deletedAt),
        ne(agents.status, 'archived'),
      ));

    const target = agentId ? rows.find((a) => a.id === agentId) : undefined;
    const resolved = target ?? rows.find((a) => a.status === 'published');
    if (!resolved || resolved.status !== 'published') return null;
    return resolved;
  }

  private async buildHistory(tenantId: string, conversationId: string, excludeMessageId: string): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
    const rows = await this.db
      .select()
      .from(messages)
      .where(and(
        eq(messages.conversationId, conversationId),
        eq(messages.tenantId, tenantId),
      ))
      .orderBy(desc(messages.createdAt))
      .limit(20);

    return rows
      .filter((m) => m.providerMessageId !== excludeMessageId)
      .reverse()
      .map((m) => ({
        role: m.direction === 'inbound' ? ('user' as const) : ('assistant' as const),
        content: (m.content as Record<string, unknown>)['text'] as string ?? '',
      }))
      .filter((m) => m.content.trim());
  }

  // ─── Message sending ───────────────────────────────────────────────────────

  private async sendReply(account: MetaSocialAccount, recipientId: string, text: string): Promise<void> {
    const token = this.decryptToken(account);

    if (account.channel === 'instagram') {
      await this.sendInstagramMessage(token, account.accountId, recipientId, text);
    } else {
      await this.sendFacebookMessage(token, recipientId, text);
    }
  }

  private async sendInstagramMessage(token: string, igAccountId: string, recipientIgsid: string, text: string): Promise<void> {
    await firstValueFrom(
      this.http.post(
        `${META_GRAPH_URL}/${igAccountId}/messages`,
        {
          recipient: { id: recipientIgsid },
          message: { text },
          messaging_type: 'RESPONSE',
        },
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );
  }

  private async sendFacebookMessage(token: string, recipientPsid: string, text: string): Promise<void> {
    await firstValueFrom(
      this.http.post(
        `${META_GRAPH_URL}/me/messages`,
        {
          recipient: { id: recipientPsid },
          message: { text },
          messaging_type: 'RESPONSE',
        },
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );
  }

  private decryptToken(account: MetaSocialAccount): string {
    return this.encryption.decrypt(account.encryptedAccessToken);
  }

  // ─── Account management ────────────────────────────────────────────────────

  async listAccounts(tenantId: string, channel?: 'instagram' | 'facebook'): Promise<object[]> {
    const rows = await this.db
      .select()
      .from(metaSocialAccounts)
      .where(and(
        eq(metaSocialAccounts.tenantId, tenantId),
        isNull(metaSocialAccounts.deletedAt),
        ...(channel ? [eq(metaSocialAccounts.channel, channel)] : []),
      ))
      .orderBy(desc(metaSocialAccounts.createdAt));

    return rows.map((r) => this.toView(r));
  }

  async getAccount(tenantId: string, accountId: string): Promise<object> {
    const [account] = await this.db
      .select()
      .from(metaSocialAccounts)
      .where(and(
        eq(metaSocialAccounts.id, accountId),
        eq(metaSocialAccounts.tenantId, tenantId),
        isNull(metaSocialAccounts.deletedAt),
      ))
      .limit(1);

    if (!account) throw new NotFoundException('Social account not found');
    return this.toView(account);
  }

  /**
   * Saves a connected Meta social account after OAuth exchange.
   * Called from the OAuth callback handler.
   */
  async saveAccount(
    tenantId: string,
    dto: ConnectMetaSocialDto,
    userId: string,
  ): Promise<object> {
    const appId = this.config.get<string>('META_APP_ID') ?? '';
    const verifyToken = crypto.randomBytes(24).toString('hex');

    const [saved] = await this.db
      .insert(metaSocialAccounts)
      .values({
        tenantId,
        channel: dto.channel,
        accountId: dto.accountId,
        accountName: dto.accountName,
        username: dto.username,
        encryptedAccessToken: this.encryption.encrypt(dto.accessToken),
        appId,
        encryptedVerifyToken: this.encryption.encrypt(verifyToken),
        status: 'connected',
        permissions: dto.permissions ?? [],
        agentId: dto.agentId ?? null,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        connectedByUserId: userId,
      })
      .onConflictDoNothing()
      .returning();

    if (!saved) throw new ConflictException('Account already connected');

    await this.audit.log({
      action: `${dto.channel}.account_connected`,
      resourceType: 'meta_social_account',
      resourceId: saved.id,
      tenantId,
      userId,
      metadata: { channel: dto.channel, accountId: dto.accountId },
    });

    return this.toView(saved);
  }

  async setAgent(tenantId: string, accountId: string, dto: SetMetaSocialAgentDto, userId: string): Promise<object> {
    const [account] = await this.db
      .select()
      .from(metaSocialAccounts)
      .where(and(
        eq(metaSocialAccounts.id, accountId),
        eq(metaSocialAccounts.tenantId, tenantId),
        isNull(metaSocialAccounts.deletedAt),
      ))
      .limit(1);

    if (!account) throw new NotFoundException('Social account not found');

    const [updated] = await this.db
      .update(metaSocialAccounts)
      .set({ agentId: dto.agentId ?? null, updatedAt: new Date() })
      .where(eq(metaSocialAccounts.id, accountId))
      .returning();

    await this.audit.log({
      action: `${account.channel}.agent_changed`,
      resourceType: 'meta_social_account',
      resourceId: accountId,
      tenantId,
      userId,
      metadata: { agentId: dto.agentId },
    });

    return this.toView(updated!);
  }

  async disconnectAccount(tenantId: string, accountId: string, userId: string): Promise<void> {
    const [account] = await this.db
      .select()
      .from(metaSocialAccounts)
      .where(and(
        eq(metaSocialAccounts.id, accountId),
        eq(metaSocialAccounts.tenantId, tenantId),
        isNull(metaSocialAccounts.deletedAt),
      ))
      .limit(1);

    if (!account) throw new NotFoundException('Social account not found');

    await this.db
      .update(metaSocialAccounts)
      .set({ status: 'disconnected', deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(metaSocialAccounts.id, accountId));

    await this.audit.log({
      action: `${account.channel}.account_disconnected`,
      resourceType: 'meta_social_account',
      resourceId: accountId,
      tenantId,
      userId,
      metadata: { channel: account.channel, accountId: account.accountId },
    });
  }

  /** Returns a safe view — NEVER includes encrypted tokens. */
  toView(account: MetaSocialAccount): object {
    return {
      id: account.id,
      tenantId: account.tenantId,
      channel: account.channel,
      accountId: account.accountId,
      accountName: account.accountName,
      username: account.username,
      status: account.status,
      webhookSubscribed: account.webhookSubscribed,
      permissions: account.permissions,
      agentId: account.agentId,
      expiresAt: account.expiresAt,
      lastWebhookAt: account.lastWebhookAt,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  }

  // ─── Human reply (from Inbox / handoff) ───────────────────────────────────

  /**
   * Sends a human-authored reply to a contact on Instagram or Facebook.
   * Called by ConversationsService when a human agent responds via the Inbox.
   */
  async sendHumanReply(
    tenantId: string,
    conversationId: string,
    channel: 'instagram' | 'facebook',
    text: string,
    userId: string,
  ): Promise<typeof messages.$inferSelect> {
    const [conv] = await this.db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)))
      .limit(1);
    if (!conv) throw new NotFoundException('Conversation not found');

    // channelConversationId holds the sender's scoped user ID
    const recipientId = conv.channelConversationId;
    if (!recipientId) throw new NotFoundException('Recipient ID not found in conversation');

    // Find the connected account for this channel
    const account = await this.findAccountByRecipient(channel, await this.resolveRecipientAccountId(tenantId, channel));
    if (!account) throw new NotFoundException(`No connected ${channel} account for tenant`);

    await this.sendReply(account, recipientId, text);

    const [msg] = await this.db
      .insert(messages)
      .values({
        conversationId,
        tenantId,
        direction: 'outbound',
        status: 'sent',
        content: { text },
        sentByUserId: userId,
        isAiGenerated: false,
      })
      .returning();

    await this.db
      .update(conversations)
      .set({ lastMessageAt: new Date(), updatedAt: new Date(), aiPausedAt: new Date() })
      .where(and(eq(conversations.id, conversationId), eq(conversations.tenantId, tenantId)));

    return msg!;
  }

  private async resolveRecipientAccountId(tenantId: string, channel: 'instagram' | 'facebook'): Promise<string> {
    const [account] = await this.db
      .select({ accountId: metaSocialAccounts.accountId })
      .from(metaSocialAccounts)
      .where(and(
        eq(metaSocialAccounts.tenantId, tenantId),
        eq(metaSocialAccounts.channel, channel),
        eq(metaSocialAccounts.status, 'connected'),
        isNull(metaSocialAccounts.deletedAt),
      ))
      .limit(1);
    return account?.accountId ?? '';
  }

  // ─── OAuth flow helpers ────────────────────────────────────────────────────

  /**
   * Exchanges a short-lived OAuth code for a long-lived page access token.
   * Called from the OAuth callback endpoint.
   */
  async exchangeCodeForToken(code: string, redirectUri: string): Promise<{
    accessToken: string;
    expiresAt: string | null;
    pages: Array<{ id: string; name: string; accessToken: string; instagramAccountId?: string; instagramUsername?: string }>;
  }> {
    const appId = this.config.get<string>('META_APP_ID') ?? '';
    const appSecret = this.config.get<string>('META_APP_SECRET') ?? '';

    // Step 1: Exchange code → short-lived user token
    const tokenRes = await firstValueFrom(
      this.http.get<{ access_token: string; token_type: string; expires_in?: number }>(
        `${META_GRAPH_URL}/oauth/access_token`,
        { params: { client_id: appId, client_secret: appSecret, redirect_uri: redirectUri, code } },
      ),
    );
    const shortLivedToken = tokenRes.data.access_token;

    // Step 2: Exchange for long-lived user token
    const longTokenRes = await firstValueFrom(
      this.http.get<{ access_token: string; token_type: string; expires_in?: number }>(
        `${META_GRAPH_URL}/oauth/access_token`,
        { params: { grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: shortLivedToken } },
      ),
    );
    const longLivedUserToken = longTokenRes.data.access_token;
    const expiresInSeconds = longTokenRes.data.expires_in;
    const expiresAt = expiresInSeconds
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : null;

    // Step 3: Get pages with page access tokens
    const pagesRes = await firstValueFrom(
      this.http.get<{ data: Array<{ id: string; name: string; access_token: string }> }>(
        `${META_GRAPH_URL}/me/accounts`,
        { params: { access_token: longLivedUserToken } },
      ),
    );

    // Step 4: For each page, check for linked Instagram account
    const pages = await Promise.all(
      pagesRes.data.data.map(async (page) => {
        try {
          const igRes = await firstValueFrom(
            this.http.get<{ instagram_business_account?: { id: string; username?: string } }>(
              `${META_GRAPH_URL}/${page.id}`,
              { params: { fields: 'instagram_business_account{id,username}', access_token: page.access_token } },
            ),
          );
          return {
            id: page.id,
            name: page.name,
            accessToken: page.access_token,
            instagramAccountId: igRes.data.instagram_business_account?.id,
            instagramUsername: igRes.data.instagram_business_account?.username,
          };
        } catch {
          return { id: page.id, name: page.name, accessToken: page.access_token };
        }
      }),
    );

    return { accessToken: longLivedUserToken, expiresAt, pages };
  }
}
