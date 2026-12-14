import { api } from './api';

export type MetaSocialChannel = 'instagram' | 'facebook';
export type MetaSocialStatus = 'pending' | 'connected' | 'disconnected' | 'error' | 'token_expired';

export interface MetaSocialAccount {
  id: string;
  tenantId: string;
  channel: MetaSocialChannel;
  accountId: string;
  accountName: string | null;
  username: string | null;
  status: MetaSocialStatus;
  webhookSubscribed: boolean;
  permissions: string[];
  agentId: string | null;
  expiresAt: string | null;
  lastWebhookAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OAuthPage {
  id: string;
  name: string;
  accessToken: string;
  instagramAccountId?: string;
  instagramUsername?: string;
}

export interface OAuthCallbackResult {
  accessToken: string;
  expiresAt: string | null;
  pages: OAuthPage[];
}

export interface ConnectMetaSocialPayload {
  channel: MetaSocialChannel;
  accountId: string;
  accountName: string;
  username?: string | undefined;
  accessToken: string;
  permissions?: string[] | undefined;
  agentId?: string | undefined;
  expiresAt?: string | undefined;
}

export const metaSocialApi = {
  listInstagram: (tenantId: string) =>
    api.get<MetaSocialAccount[]>(`/v1/tenants/${tenantId}/instagram/accounts`),

  listFacebook: (tenantId: string) =>
    api.get<MetaSocialAccount[]>(`/v1/tenants/${tenantId}/facebook/accounts`),

  connectInstagram: (tenantId: string, payload: Omit<ConnectMetaSocialPayload, 'channel'>) =>
    api.post<MetaSocialAccount>(`/v1/tenants/${tenantId}/instagram/accounts`, { ...payload, channel: 'instagram' }),

  connectFacebook: (tenantId: string, payload: Omit<ConnectMetaSocialPayload, 'channel'>) =>
    api.post<MetaSocialAccount>(`/v1/tenants/${tenantId}/facebook/accounts`, { ...payload, channel: 'facebook' }),

  setInstagramAgent: (tenantId: string, accountId: string, agentId: string | null) =>
    api.patch<MetaSocialAccount>(`/v1/tenants/${tenantId}/instagram/accounts/${accountId}/agent`, { agentId }),

  setFacebookAgent: (tenantId: string, accountId: string, agentId: string | null) =>
    api.patch<MetaSocialAccount>(`/v1/tenants/${tenantId}/facebook/accounts/${accountId}/agent`, { agentId }),

  disconnectInstagram: (tenantId: string, accountId: string) =>
    api.delete(`/v1/tenants/${tenantId}/instagram/accounts/${accountId}`),

  disconnectFacebook: (tenantId: string, accountId: string) =>
    api.delete(`/v1/tenants/${tenantId}/facebook/accounts/${accountId}`),

  oauthCallback: (code: string, redirectUri: string) =>
    api.get<OAuthCallbackResult>(`/v1/oauth/meta/callback`, { params: { code, redirect_uri: redirectUri } }),
};
