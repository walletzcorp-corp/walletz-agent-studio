import { Injectable, Logger } from '@nestjs/common';
import type { MetaCloudWhatsAppProvider } from '../providers/meta-cloud/meta-cloud.provider';
import type { WhatsAppWebProvider } from '../providers/whatsapp-web/whatsapp-web.provider';
import type { BspWhatsAppProvider } from '../providers/bsp/bsp.provider';
import type { WhatsAppProviderType, OutgoingChannelMessage, IncomingChannelMessage } from '../types/provider.types';
import { FEATURE_FLAGS } from '../types/provider.types';

export type ProviderSendCallback = (msg: IncomingChannelMessage) => Promise<void>;

@Injectable()
export class WhatsAppGatewayService {
  private readonly logger = new Logger(WhatsAppGatewayService.name);
  private inboundHandler?: ProviderSendCallback;

  constructor(
    private readonly metaCloud: MetaCloudWhatsAppProvider,
    private readonly whatsappWeb: WhatsAppWebProvider,
    private readonly bsp: BspWhatsAppProvider,
  ) {}

  /** Register the handler that processes normalized inbound messages. */
  onInbound(handler: ProviderSendCallback): void {
    this.inboundHandler = handler;
  }

  /** Route an incoming message (from any provider) into the pipeline. */
  async routeInbound(msg: IncomingChannelMessage): Promise<void> {
    if (!this.inboundHandler) {
      this.logger.warn('No inbound handler registered — message dropped');
      return;
    }
    await this.inboundHandler(msg);
  }

  /** Send a message through the correct provider for a given connection. */
  async send(provider: WhatsAppProviderType, msg: OutgoingChannelMessage): Promise<string> {
    switch (provider) {
      case 'meta_cloud':
        if (!FEATURE_FLAGS.WHATSAPP_META_ENABLED()) throw new Error('Meta Cloud provider is disabled');
        return this.metaCloud.send(msg.connectionId, msg);

      case 'whatsapp_web':
        if (!FEATURE_FLAGS.WHATSAPP_WEB_ENABLED()) throw new Error('WhatsApp Web provider is disabled');
        return this.whatsappWeb.send(msg.connectionId, msg);

      case 'bsp':
        if (!FEATURE_FLAGS.WHATSAPP_BSP_ENABLED()) throw new Error('BSP provider is disabled');
        return this.bsp.send(msg.connectionId, msg);

      default:
        throw new Error(`Unknown WhatsApp provider: ${provider as string}`);
    }
  }

  /** Disconnect a connection (cleans up in-memory state). */
  async disconnect(provider: WhatsAppProviderType, connectionId: string): Promise<void> {
    switch (provider) {
      case 'meta_cloud': return this.metaCloud.disconnect(connectionId);
      case 'whatsapp_web': return this.whatsappWeb.disconnect(connectionId);
      case 'bsp': return this.bsp.disconnect(connectionId);
    }
  }

  getMetaCloudProvider(): MetaCloudWhatsAppProvider { return this.metaCloud; }
  getWhatsAppWebProvider(): WhatsAppWebProvider { return this.whatsappWeb; }
}
