import { Injectable, Logger } from '@nestjs/common';
import type { IWhatsAppProvider } from '../interfaces/whatsapp-provider.interface';
import type { OutgoingChannelMessage, WhatsAppProviderType } from '../../types/provider.types';

type BaileysSocket = {
  sendMessage: (jid: string, content: { text: string }) => Promise<unknown>;
  logout: () => Promise<void>;
  ev: { on: (event: string, cb: (...args: unknown[]) => void) => void };
  ws: { readyState: number };
};

type BaileysAuthState = {
  state: unknown;
  saveCreds: () => void;
};

type SessionEntry = {
  socket: BaileysSocket;
  connectionId: string;
  state: BaileysAuthState;
  onSessionSaved?: (encryptedJson: string) => Promise<void>;
  status: 'waiting_qr' | 'connecting' | 'connected' | 'reconnecting' | 'error';
};

@Injectable()
export class WhatsAppWebProvider implements IWhatsAppProvider {
  readonly providerType: WhatsAppProviderType = 'whatsapp_web';
  private readonly logger = new Logger(WhatsAppWebProvider.name);
  private readonly sessions = new Map<string, SessionEntry>();

  async send(connectionId: string, msg: OutgoingChannelMessage): Promise<string> {
    const session = this.sessions.get(connectionId);
    if (!session || session.status !== 'connected') {
      throw new Error(`WhatsAppWeb: session ${connectionId} not connected`);
    }
    const jid = this.toJid(msg.recipient);
    const sent = await session.socket.sendMessage(jid, { text: msg.content.text ?? '' });
    const msgId = (sent as { key?: { id?: string } })?.key?.id ?? `wa-${Date.now()}`;
    this.logger.debug(`WA Web sent to=${jid} msgId=${msgId}`);
    return msgId;
  }

  async disconnect(connectionId: string): Promise<void> {
    const session = this.sessions.get(connectionId);
    if (session) {
      try { await session.socket.logout(); } catch { /* already disconnected */ }
      this.sessions.delete(connectionId);
    }
  }

  async restoreSession(connectionId: string): Promise<boolean> {
    // Called on startup to reconnect persisted sessions
    // The service layer passes the decrypted session data via requestQr with onConnected
    const session = this.sessions.get(connectionId);
    return session?.status === 'connected';
  }

  async requestQr(
    connectionId: string,
    onQr: (qr: string) => void,
    onConnected: () => void,
    onError: (err: Error) => void,
    options?: {
      savedAuthState?: unknown;
      onSessionSaved?: (encryptedJson: string) => Promise<void>;
      encryptFn?: (plain: string) => string;
    },
  ): Promise<void> {
    // Lazy-load Baileys to avoid import issues at startup
     
    const { default: makeWASocket, DisconnectReason, useMultiFileAuthState } = require('@whiskeysockets/baileys') as {
      default: (opts: unknown) => BaileysSocket;
      DisconnectReason: Record<string, number>;
      useMultiFileAuthState: (dir: string) => Promise<BaileysAuthState>;
    };

    // Use an in-memory auth state if we have saved data, otherwise create fresh
    let authState: BaileysAuthState;
    if (options?.savedAuthState) {
      authState = await this.buildMemoryAuthState(options.savedAuthState);
    } else {
      // Temp dir for initial QR — session will be saved to DB on connect
      const os = await import('os');
      const path = await import('path');
      const tmpDir = path.join(os.tmpdir(), `walletz-wa-${connectionId}`);
      authState = await useMultiFileAuthState(tmpDir);
    }

    const socket = makeWASocket({
      auth: authState.state,
      printQRInTerminal: false,
      logger: { level: 'silent', trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, fatal: () => {}, child: () => ({ level: 'silent', trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, fatal: () => {}, child: () => ({}) }) },
      browser: ['Walletz Agent Studio', 'Chrome', '125.0.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    const entry: SessionEntry = {
      socket,
      connectionId,
      state: authState,
      onSessionSaved: options?.onSessionSaved,
      status: 'waiting_qr',
    };
    this.sessions.set(connectionId, entry);

    socket.ev.on('connection.update', async (update: unknown) => {
      const { connection, lastDisconnect, qr } = update as {
        connection?: string;
        lastDisconnect?: { error?: { output?: { statusCode?: number } } };
        qr?: string;
      };

      if (qr) {
        entry.status = 'waiting_qr';
        onQr(qr);
      }

      if (connection === 'open') {
        entry.status = 'connected';
        this.logger.log(`WA Web connected: ${connectionId}`);

        // Persist session
        if (entry.onSessionSaved) {
          try {
            const authJson = JSON.stringify(authState.state);
            const toEncrypt = options?.encryptFn ? options.encryptFn(authJson) : authJson;
            await entry.onSessionSaved(toEncrypt);
          } catch (err) {
            this.logger.error(`Failed to persist WA Web session: ${err}`);
          }
        }

        onConnected();
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        this.logger.warn(`WA Web ${connectionId} closed statusCode=${statusCode} reconnect=${shouldReconnect}`);

        if (shouldReconnect) {
          entry.status = 'reconnecting';
          // Delay and attempt reconnect
          setTimeout(() => {
            if (this.sessions.has(connectionId)) {
              void this.requestQr(connectionId, onQr, onConnected, onError, options);
            }
          }, 5000);
        } else {
          // Logged out — session is dead
          entry.status = 'error';
          this.sessions.delete(connectionId);
          onError(new Error('WhatsApp session logged out — QR scan required'));
        }
      }
    });

    socket.ev.on('creds.update', async () => {
      authState.saveCreds();
      if (entry.onSessionSaved && entry.status === 'connected') {
        try {
          const authJson = JSON.stringify(authState.state);
          const toEncrypt = options?.encryptFn ? options.encryptFn(authJson) : authJson;
          await entry.onSessionSaved(toEncrypt);
        } catch (err) {
          this.logger.error(`Failed to update WA Web session: ${err}`);
        }
      }
    });
  }

  getStatus(connectionId: string): 'waiting_qr' | 'connecting' | 'connected' | 'reconnecting' | 'error' | 'disconnected' {
    return this.sessions.get(connectionId)?.status ?? 'disconnected';
  }

  private toJid(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    return `${digits}@s.whatsapp.net`;
  }

  private async buildMemoryAuthState(savedState: unknown): Promise<BaileysAuthState> {
    // Build a Baileys-compatible in-memory auth state from persisted JSON
    const state = typeof savedState === 'string' ? JSON.parse(savedState) : savedState;
    return {
      state,
      saveCreds: () => { /* handled via creds.update event */ },
    };
  }
}
