import type { WhatsAppProviderType, OutgoingChannelMessage } from '../../types/provider.types';

export const WHATSAPP_PROVIDER = Symbol('WHATSAPP_PROVIDER');

export interface IWhatsAppProvider {
  readonly providerType: WhatsAppProviderType;

  /**
   * Send a text (or media) message via this provider.
   * Returns the provider-side message ID.
   */
  send(connectionId: string, msg: OutgoingChannelMessage): Promise<string>;

  /**
   * Request a QR code for WA Web connections.
   * Calls the callback with each new QR string until connected or errored.
   * No-op for providers that don't use QR.
   */
  requestQr?(
    connectionId: string,
    onQr: (qr: string) => void,
    onConnected: () => void,
    onError: (err: Error) => void,
  ): Promise<void>;

  /**
   * Gracefully disconnect a connection.
   */
  disconnect(connectionId: string): Promise<void>;

  /**
   * Restore a persistent session on startup (WA Web).
   */
  restoreSession?(connectionId: string): Promise<boolean>;
}
