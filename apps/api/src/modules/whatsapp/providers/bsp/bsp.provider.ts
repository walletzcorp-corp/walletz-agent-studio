import { Injectable } from '@nestjs/common';
import type { IWhatsAppProvider } from '../interfaces/whatsapp-provider.interface';
import type { OutgoingChannelMessage, WhatsAppProviderType } from '../../types/provider.types';

/**
 * BSP (Business Solution Provider) stub.
 * Implement a specific BSP (e.g. Infobip, Twilio, 360dialog) by
 * filling in send() and registering credentials in register().
 */
@Injectable()
export class BspWhatsAppProvider implements IWhatsAppProvider {
  readonly providerType: WhatsAppProviderType = 'bsp';

  async send(_connectionId: string, _msg: OutgoingChannelMessage): Promise<string> {
    throw new Error('BSP provider not implemented. Configure a specific BSP partner.');
  }

  async disconnect(_connectionId: string): Promise<void> {
    // No-op until a real BSP is wired
  }
}
