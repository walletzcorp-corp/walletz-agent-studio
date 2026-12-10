import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import type { IWhatsAppProvider } from '../interfaces/whatsapp-provider.interface';
import type { OutgoingChannelMessage, WhatsAppProviderType } from '../../types/provider.types';

export const META_GRAPH_URL = 'https://graph.facebook.com/v22.0';

@Injectable()
export class MetaCloudWhatsAppProvider implements IWhatsAppProvider {
  readonly providerType: WhatsAppProviderType = 'meta_cloud';
  private readonly logger = new Logger(MetaCloudWhatsAppProvider.name);

  /** phoneNumberId → decrypted access token (populated externally) */
  private readonly tokens = new Map<string, string>();
  /** connectionId → phoneNumberId */
  private readonly connections = new Map<string, string>();

  constructor(private readonly httpService: HttpService) {}

  /**
   * Register a Meta Cloud connection so this provider knows which
   * phone number ID and access token to use when sending.
   */
  register(connectionId: string, phoneNumberId: string, decryptedToken: string): void {
    this.connections.set(connectionId, phoneNumberId);
    this.tokens.set(connectionId, decryptedToken);
  }

  unregister(connectionId: string): void {
    this.connections.delete(connectionId);
    this.tokens.delete(connectionId);
  }

  async send(connectionId: string, msg: OutgoingChannelMessage): Promise<string> {
    const phoneNumberId = this.connections.get(connectionId);
    const token = this.tokens.get(connectionId);
    if (!phoneNumberId || !token) {
      throw new Error(`MetaCloud: no registered connection for ${connectionId}`);
    }

    const to = msg.recipient.replace(/^\+/, '');
    const resp = await firstValueFrom(
      this.httpService.post(
        `${META_GRAPH_URL}/${phoneNumberId}/messages`,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'text',
          text: { preview_url: false, body: msg.content.text ?? '' },
        },
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );

    const data = resp.data as { messages?: Array<{ id: string }> };
    const messageId = data.messages?.[0]?.id;
    if (!messageId) throw new Error('Meta retornou sucesso sem messages[0].id');
    this.logger.debug(`MetaCloud sent to=${to} msgId=${messageId}`);
    return messageId;
  }

  async disconnect(connectionId: string): Promise<void> {
    this.unregister(connectionId);
  }
}
