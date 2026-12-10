export type WhatsAppProviderType = 'meta_cloud' | 'whatsapp_web' | 'bsp';

export type WhatsAppConnectionStatus =
  | 'disconnected'
  | 'waiting_qr'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'expired'
  | 'error';

export interface IncomingChannelMessage {
  id: string;
  provider: WhatsAppProviderType;
  tenantId: string;
  connectionId: string;
  from: string;
  to: string;
  type: 'text' | 'image' | 'audio' | 'video' | 'document' | 'sticker' | 'location' | 'contacts' | 'reaction' | 'unknown';
  text?: string;
  media?: {
    url?: string;
    mimeType?: string;
    caption?: string;
    filename?: string;
  };
  timestamp: Date;
  metadata?: Record<string, unknown>;
}

export interface OutgoingChannelMessage {
  connectionId: string;
  recipient: string;
  type: 'text' | 'image' | 'document';
  content: { text?: string };
  media?: { url?: string; caption?: string; filename?: string };
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
}

export const FEATURE_FLAGS = {
  WHATSAPP_META_ENABLED: () => process.env['WHATSAPP_META_ENABLED'] !== 'false',
  WHATSAPP_WEB_ENABLED: () => process.env['WHATSAPP_WEB_ENABLED'] === 'true',
  WHATSAPP_BSP_ENABLED: () => process.env['WHATSAPP_BSP_ENABLED'] === 'true',
};
