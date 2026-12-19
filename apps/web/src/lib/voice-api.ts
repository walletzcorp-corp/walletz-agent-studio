import { api } from './api';

export type VoiceConnectionStatus =
  | 'connected'
  | 'invalid_credential'
  | 'insufficient_permission'
  | 'unavailable'
  | 'limit_reached';

export interface VoiceConnection {
  id: string;
  provider: string;
  keyMask: string;
  status: VoiceConnectionStatus;
  lastValidatedAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

export const VOICE_STATUS_LABELS: Record<VoiceConnectionStatus, string> = {
  connected: 'Conectado',
  invalid_credential: 'Credencial inválida',
  insufficient_permission: 'Permissão insuficiente',
  unavailable: 'Serviço indisponível',
  limit_reached: 'Limite atingido',
};

const base = (tenantId: string) => `/tenants/${tenantId}/voice/connection`;

export const voiceApi = {
  getConnection: (tenantId: string) => api.get<{ connection: VoiceConnection | null }>(base(tenantId)),
  connect: (tenantId: string, apiKey: string) => api.put<VoiceConnection>(base(tenantId), { apiKey }),
  test: (tenantId: string) => api.post<VoiceConnection>(`${base(tenantId)}/test`),
  disconnect: (tenantId: string) => api.delete(base(tenantId)),
};
