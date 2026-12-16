import { api } from './api';

export type LinkedinAccountType = 'member' | 'organization';
export type LinkedinStatus = 'pending' | 'connected' | 'disconnected' | 'error' | 'token_expired';

export interface LinkedinAccount {
  id: string;
  tenantId: string;
  accountType: LinkedinAccountType;
  accountId: string;
  accountName: string | null;
  vanityName: string | null;
  status: LinkedinStatus;
  permissions: string[];
  agentId: string | null;
  expiresAt: string | null;
  refreshExpiresAt: string | null;
  lastWebhookAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LinkedinOAuthMember {
  id: string;
  name: string;
  vanityName?: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  refreshExpiresAt?: string;
  permissions: string[];
}

export interface LinkedinOAuthOrganization {
  id: string;
  name: string;
  vanityName?: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  refreshExpiresAt?: string;
}

export interface LinkedinOAuthResult {
  member: LinkedinOAuthMember;
  organizations: LinkedinOAuthOrganization[];
}

export interface ConnectLinkedinPayload {
  accountType: LinkedinAccountType;
  accountId: string;
  accountName: string;
  vanityName?: string;
  accessToken: string;
  refreshToken?: string;
  permissions?: string[];
  agentId?: string;
  expiresAt?: string;
  refreshExpiresAt?: string;
}

export const linkedinApi = {
  listAccounts: (tenantId: string, type?: LinkedinAccountType) =>
    api.get<LinkedinAccount[]>(`/tenants/${tenantId}/linkedin/accounts`, {
      params: type ? { type } : undefined,
    }),

  connectAccount: (tenantId: string, payload: ConnectLinkedinPayload) =>
    api.post<LinkedinAccount>(`/tenants/${tenantId}/linkedin/accounts`, payload),

  setAgent: (tenantId: string, accountId: string, agentId: string | null) =>
    api.patch<LinkedinAccount>(
      `/tenants/${tenantId}/linkedin/accounts/${accountId}/agent`,
      { agentId },
    ),

  disconnectAccount: (tenantId: string, accountId: string) =>
    api.delete(`/tenants/${tenantId}/linkedin/accounts/${accountId}`),

  oauthCallback: (code: string, redirectUri: string, appType?: string) =>
    api.get<LinkedinOAuthResult>('/oauth/linkedin/callback', {
      params: { code, redirect_uri: redirectUri, ...(appType && { app_type: appType }) },
    }),

  createPost: (tenantId: string, accountId: string, text: string, visibility?: 'PUBLIC' | 'CONNECTIONS') =>
    api.post<{ postId: string; url: string }>(
      `/tenants/${tenantId}/linkedin/accounts/${accountId}/posts`,
      { text, visibility },
    ),
};
