import { api } from './api';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  traceId?: string;
  error?: string;
}

export interface LabChatResponse {
  traceId: string;
  reply: string;
  inputTokens: number;
  outputTokens: number;
  retrievedChunks: Array<{ content: string; source: string }>;
  toolCallsExecuted?: string[];
}

export interface LabSession {
  id: string;
  agentId: string | null;
  title: string | null;
  mode: string;
  messageCount?: number;
  messages?: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export const labApi = {
  chat: (
    tenantId: string,
    agentId: string,
    message: string,
    history?: ChatMessage[],
    sessionId?: string,
  ) =>
    api.post<LabChatResponse>(`/tenants/${tenantId}/lab/chat`, {
      agentId,
      message,
      history,
      conversationId: sessionId,
    }),

  createSession: (tenantId: string, agentId: string, mode: 'simulation' | 'integration' = 'simulation') =>
    api.post<LabSession>(`/tenants/${tenantId}/lab/sessions`, { agentId, mode }),

  listSessions: (tenantId: string, agentId?: string) =>
    api.get<LabSession[]>(`/tenants/${tenantId}/lab/sessions${agentId ? `?agentId=${agentId}` : ''}`),

  getSession: (tenantId: string, sessionId: string) =>
    api.get<LabSession>(`/tenants/${tenantId}/lab/sessions/${sessionId}`),

  updateSession: (tenantId: string, sessionId: string, updates: { title?: string; messages?: ChatMessage[] }) =>
    api.patch<LabSession>(`/tenants/${tenantId}/lab/sessions/${sessionId}`, updates),

  deleteSession: (tenantId: string, sessionId: string) =>
    api.delete(`/tenants/${tenantId}/lab/sessions/${sessionId}`),
};
