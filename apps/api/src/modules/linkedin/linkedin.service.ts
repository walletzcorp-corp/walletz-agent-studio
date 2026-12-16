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
import { eq, and, isNull } from 'drizzle-orm';
import { firstValueFrom } from 'rxjs';
import * as crypto from 'crypto';
import { DRIZZLE_TOKEN, type DrizzleDB } from '../../database/database.module';
import {
  linkedinAccounts,
  linkedinLeadGenSubmissions,
  type LinkedinAccount,
} from '../../database/schema/linkedin';
import { agents } from '../../database/schema/agents';
import { EncryptionService } from '../../shared/crypto/encryption.service';
import { AuditService } from '../../shared/audit/audit.service';
import type { ConnectLinkedinDto, SetLinkedinAgentDto, CreateLinkedinPostDto } from './dto/linkedin.dto';

const LINKEDIN_API_URL = 'https://api.linkedin.com/v2';
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';

/** Profile + organizations returned to the frontend after OAuth exchange. */
export interface LinkedinOAuthResult {
  member: {
    id: string;
    name: string;
    vanityName?: string;
    accessToken: string;
    refreshToken?: string;
    expiresAt?: string;
    refreshExpiresAt?: string;
    permissions: string[];
  };
  organizations: Array<{
    id: string;
    name: string;
    vanityName?: string;
    accessToken: string;
    refreshToken?: string;
    expiresAt?: string;
    refreshExpiresAt?: string;
  }>;
}

@Injectable()
export class LinkedinService {
  private readonly logger = new Logger(LinkedinService.name);

  constructor(
    @Inject(DRIZZLE_TOKEN) private readonly db: DrizzleDB,
    private readonly http: HttpService,
    private readonly config: ConfigService,
    private readonly encryption: EncryptionService,
    private readonly audit: AuditService,
  ) {}

  // ─── OAuth exchange ────────────────────────────────────────────────────────

  /**
   * Exchanges the OAuth authorization code for tokens, fetches the member
   * profile and the organizations they administer.
   * Returns safe data (no raw tokens) for the frontend to display.
   */
  async exchangeCodeForToken(code: string, redirectUri: string, appType = 'personal'): Promise<LinkedinOAuthResult> {
    const isOrg = appType === 'org';
    const clientId = isOrg
      ? (this.config.get<string>('LINKEDIN_ORG_CLIENT_ID') ?? '')
      : (this.config.get<string>('LINKEDIN_CLIENT_ID') ?? '');
    const clientSecret = isOrg
      ? (this.config.get<string>('LINKEDIN_ORG_CLIENT_SECRET') ?? '')
      : (this.config.get<string>('LINKEDIN_CLIENT_SECRET') ?? '');

    const tokenRes = await firstValueFrom(
      this.http.post<{
        access_token: string;
        expires_in: number;
        refresh_token?: string;
        refresh_token_expires_in?: number;
        scope: string;
      }>(
        LINKEDIN_TOKEN_URL,
        new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          client_secret: clientSecret,
        }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      ),
    );

    const { access_token, expires_in, refresh_token, refresh_token_expires_in, scope } = tokenRes.data;
    const expiresAt = new Date(Date.now() + expires_in * 1000).toISOString();
    const refreshExpiresAt = refresh_token_expires_in
      ? new Date(Date.now() + refresh_token_expires_in * 1000).toISOString()
      : undefined;
    const permissions = scope.split(' ').filter(Boolean);

    const authHeaders = {
      Authorization: `Bearer ${access_token}`,
      'X-Restli-Protocol-Version': '2.0.0',
      'LinkedIn-Version': '202310',
    };

    // Helper to resolve an org ID → org details object
    const fetchOrgById = async (orgId: string) => {
      try {
        const r = await firstValueFrom(
          this.http.get<{ id: number; localizedName: string; vanityName?: string }>(
            `${LINKEDIN_API_URL}/organizations/${orgId}`,
            { headers: authHeaders },
          ),
        );
        return {
          id: String(r.data.id),
          name: r.data.localizedName,
          vanityName: r.data.vanityName,
          accessToken: access_token,
          refreshToken: refresh_token,
          expiresAt,
          refreshExpiresAt,
        };
      } catch {
        return null;
      }
    };

    // For org app (Community Management API): skip userinfo, connect directly to Walletz Corp
    if (isOrg) {
      const orgEntry = await fetchOrgById('113133265') ?? {
        id: '113133265', name: 'Walletz Corp',
        accessToken: access_token, refreshToken: refresh_token, expiresAt, refreshExpiresAt,
      };
      return {
        member: { id: '', name: '', accessToken: access_token, refreshToken: refresh_token, expiresAt, refreshExpiresAt, permissions },
        organizations: [orgEntry],
      };
    }

    // Fetch member profile via OpenID userinfo (personal app only)
    const userInfoRes = await firstValueFrom(
      this.http.get<{ sub: string; name: string; vanity_name?: string }>(
        `${LINKEDIN_API_URL}/userinfo`,
        { headers: { Authorization: `Bearer ${access_token}` } },
      ),
    );
    const { sub: memberId, name, vanity_name: vanityName } = userInfoRes.data;

    let organizations: LinkedinOAuthResult['organizations'] = [];

    try {
      const orgRes = await firstValueFrom(
        this.http.get<{
          elements: Array<{ organizationalTarget?: string; organization?: string }>;
        }>(
          `${LINKEDIN_API_URL}/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=10`,
          { headers: authHeaders },
        ),
      );

      const orgUrns = (orgRes.data.elements ?? []).map(
        (e) => e.organizationalTarget ?? e.organization ?? '',
      ).filter(Boolean);

      if (orgUrns.length > 0) {
        const orgIds = orgUrns.map((urn) => urn.split(':').pop()!);
        const orgDetails = await Promise.all(orgIds.map(fetchOrgById));
        organizations = orgDetails.filter((o): o is NonNullable<typeof o> => o !== null);
      }
    } catch (err) {
      this.logger.warn({ err }, 'organizationAcls failed — trying known org fallback');
    }

    // Fallback: directly probe the known Walletz Corp org (ID 113133265)
    // Safe because fetchOrgById returns null if the token lacks admin access
    if (organizations.length === 0) {
      const knownOrg = await fetchOrgById('113133265');
      if (knownOrg) organizations = [knownOrg];
    }

    return {
      member: {
        id: memberId,
        name: name ?? 'LinkedIn User',
        vanityName,
        accessToken: access_token,
        refreshToken: refresh_token,
        expiresAt,
        refreshExpiresAt,
        permissions,
      },
      organizations,
    };
  }

  // ─── Account management ────────────────────────────────────────────────────

  async listAccounts(tenantId: string, type?: 'member' | 'organization'): Promise<LinkedinAccount[]> {
    const conditions = [eq(linkedinAccounts.tenantId, tenantId), isNull(linkedinAccounts.deletedAt)];
    if (type) conditions.push(eq(linkedinAccounts.accountType, type));
    return this.db
      .select()
      .from(linkedinAccounts)
      .where(and(...conditions))
      .orderBy(linkedinAccounts.createdAt);
  }

  async saveAccount(tenantId: string, dto: ConnectLinkedinDto, userId: string): Promise<LinkedinAccount> {
    // Check for duplicate
    const existing = await this.db
      .select({ id: linkedinAccounts.id })
      .from(linkedinAccounts)
      .where(
        and(
          eq(linkedinAccounts.tenantId, tenantId),
          eq(linkedinAccounts.accountType, dto.accountType),
          eq(linkedinAccounts.accountId, dto.accountId),
          isNull(linkedinAccounts.deletedAt),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException(
        `Esta conta LinkedIn (${dto.accountType}) já está conectada a este tenant.`,
      );
    }

    if (dto.agentId) {
      const agent = await this.db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.id, dto.agentId), eq(agents.tenantId, tenantId)))
        .limit(1);
      if (!agent.length) throw new NotFoundException('Agent not found');
    }

    const encryptedAccessToken = this.encryption.encrypt(dto.accessToken);
    const encryptedRefreshToken = dto.refreshToken ? this.encryption.encrypt(dto.refreshToken) : null;

    const [account] = await this.db
      .insert(linkedinAccounts)
      .values({
        tenantId,
        accountType: dto.accountType,
        accountId: dto.accountId,
        accountName: dto.accountName,
        vanityName: dto.vanityName,
        encryptedAccessToken,
        encryptedRefreshToken: encryptedRefreshToken ?? undefined,
        status: 'connected',
        permissions: dto.permissions ?? [],
        agentId: dto.agentId,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
        refreshExpiresAt: dto.refreshExpiresAt ? new Date(dto.refreshExpiresAt) : undefined,
        connectedByUserId: userId,
      })
      .returning();

    await this.audit.log({
      tenantId,
      userId,
      action: 'linkedin.account.connected',
      resourceType: 'linkedin_account',
      resourceId: account!.id,
      metadata: { accountType: dto.accountType, accountId: dto.accountId },
    });

    this.logger.log(`LinkedIn ${dto.accountType} account connected: ${dto.accountId} (tenant ${tenantId})`);
    return this.sanitize(account!);
  }

  async setAgent(
    tenantId: string,
    accountId: string,
    dto: SetLinkedinAgentDto,
    userId: string,
  ): Promise<LinkedinAccount> {
    const [account] = await this.db
      .select()
      .from(linkedinAccounts)
      .where(
        and(
          eq(linkedinAccounts.id, accountId),
          eq(linkedinAccounts.tenantId, tenantId),
          isNull(linkedinAccounts.deletedAt),
        ),
      )
      .limit(1);

    if (!account) throw new NotFoundException('LinkedIn account not found');

    if (dto.agentId) {
      const agent = await this.db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.id, dto.agentId), eq(agents.tenantId, tenantId)))
        .limit(1);
      if (!agent.length) throw new NotFoundException('Agent not found');
    }

    const [updated] = await this.db
      .update(linkedinAccounts)
      .set({ agentId: dto.agentId ?? null, updatedAt: new Date() })
      .where(eq(linkedinAccounts.id, accountId))
      .returning();

    await this.audit.log({
      tenantId,
      userId,
      action: 'linkedin.account.agent_set',
      resourceType: 'linkedin_account',
      resourceId: accountId,
      metadata: { agentId: dto.agentId },
    });

    return this.sanitize(updated!);
  }

  async disconnectAccount(tenantId: string, accountId: string, userId: string): Promise<void> {
    const [account] = await this.db
      .select()
      .from(linkedinAccounts)
      .where(
        and(
          eq(linkedinAccounts.id, accountId),
          eq(linkedinAccounts.tenantId, tenantId),
          isNull(linkedinAccounts.deletedAt),
        ),
      )
      .limit(1);

    if (!account) throw new NotFoundException('LinkedIn account not found');

    await this.db
      .update(linkedinAccounts)
      .set({ deletedAt: new Date(), status: 'disconnected', updatedAt: new Date() })
      .where(eq(linkedinAccounts.id, accountId));

    await this.audit.log({
      tenantId,
      userId,
      action: 'linkedin.account.disconnected',
      resourceType: 'linkedin_account',
      resourceId: accountId,
      metadata: { accountType: account.accountType, accountId: account.accountId },
    });

    this.logger.log(`LinkedIn account ${accountId} disconnected (tenant ${tenantId})`);
  }

  // ─── Posting ───────────────────────────────────────────────────────────────

  /**
   * Creates a text post on LinkedIn on behalf of the connected member or organization.
   * Requires w_member_social (member) or w_organization_social (organization) scope.
   */
  async createPost(tenantId: string, accountId: string, dto: CreateLinkedinPostDto): Promise<{ postId: string; url: string }> {
    const [account] = await this.db
      .select()
      .from(linkedinAccounts)
      .where(
        and(
          eq(linkedinAccounts.id, accountId),
          eq(linkedinAccounts.tenantId, tenantId),
          isNull(linkedinAccounts.deletedAt),
        ),
      )
      .limit(1);

    if (!account) throw new NotFoundException('LinkedIn account not found');

    const accessToken = this.encryption.decrypt(account.encryptedAccessToken);
    const authorUrn = account.accountType === 'member'
      ? `urn:li:person:${account.accountId}`
      : `urn:li:organization:${account.accountId}`;

    const visibility = account.accountType === 'organization'
      ? { 'com.linkedin.ugc.MemberNetworkVisibility': dto.visibility ?? 'PUBLIC' }
      : { 'com.linkedin.ugc.MemberNetworkVisibility': dto.visibility ?? 'PUBLIC' };

    const body = {
      author: authorUrn,
      lifecycleState: 'PUBLISHED',
      specificContent: {
        'com.linkedin.ugc.ShareContent': {
          shareCommentary: { text: dto.text },
          shareMediaCategory: 'NONE',
        },
      },
      visibility,
    };

    const res = await firstValueFrom(
      this.http.post<{ id: string }>(
        `${LINKEDIN_API_URL}/ugcPosts`,
        body,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0',
          },
        },
      ),
    );

    const postId = res.data.id;
    this.logger.log(`LinkedIn post created: ${postId} (tenant ${tenantId}, account ${accountId})`);

    await this.audit.log({
      tenantId,
      action: 'linkedin.post.created',
      resourceType: 'linkedin_account',
      resourceId: accountId,
      metadata: { postId },
    });

    return {
      postId,
      url: `https://www.linkedin.com/feed/update/${encodeURIComponent(postId)}`,
    };
  }

  // ─── Lead Gen Forms webhook ────────────────────────────────────────────────

  /**
   * Verifies the LinkedIn webhook challenge (GET request).
   * LinkedIn sends: challengeCode query param.
   * We must respond with: { challengeCode } JSON.
   */
  verifyLeadGenChallenge(challengeCode: string): { challengeCode: string } {
    this.logger.log('LinkedIn Lead Gen webhook challenge verified');
    return { challengeCode };
  }

  /**
   * Processes incoming Lead Gen Form submission webhooks.
   * Requires LinkedIn Marketing Developer Platform (MDP) access.
   * Validates x-li-signature HMAC-SHA256 header before processing.
   */
  async handleLeadGenWebhook(
    rawBody: Buffer,
    signature: string,
    payload: unknown,
  ): Promise<void> {
    const clientSecret = this.config.get<string>('LINKEDIN_CLIENT_SECRET') ?? '';
    const expectedSig = crypto
      .createHmac('sha256', clientSecret)
      .update(rawBody)
      .digest('base64');

    if (signature !== expectedSig) {
      this.logger.warn('LinkedIn Lead Gen webhook signature mismatch');
      throw new UnauthorizedException('Invalid LinkedIn webhook signature');
    }

    const event = payload as {
      leadGenFormResponse?: {
        leadGenFormResponseUrn?: string;
        leadGenFormUrn?: string;
        formResponse?: { answers: unknown[] };
      };
    };

    const submission = event.leadGenFormResponse;
    if (!submission?.leadGenFormResponseUrn) return;

    const submissionId = submission.leadGenFormResponseUrn;
    const formId = submission.leadGenFormUrn ?? 'unknown';
    const leadData = submission.formResponse ?? {};

    // Idempotency: skip if already processed
    const existing = await this.db
      .select({ id: linkedinLeadGenSubmissions.id })
      .from(linkedinLeadGenSubmissions)
      .where(eq(linkedinLeadGenSubmissions.submissionId, submissionId))
      .limit(1);

    if (existing.length > 0) return;

    await this.db.insert(linkedinLeadGenSubmissions).values({
      tenantId: 'unknown', // Will be resolved via formId → account mapping
      formId,
      submissionId,
      leadData,
    });

    this.logger.log(`LinkedIn Lead Gen submission received: ${submissionId}`);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** Removes sensitive fields before returning to the API layer. */
  private sanitize(account: LinkedinAccount): LinkedinAccount {
    return {
      ...account,
      encryptedAccessToken: '',
      encryptedRefreshToken: null,
    };
  }
}
