import { Injectable, Logger } from '@nestjs/common';
import type { IWhatsAppProvider } from '../interfaces/whatsapp-provider.interface';
import type { OutgoingChannelMessage, IncomingChannelMessage, WhatsAppProviderType } from '../../types/provider.types';

type BaileysSocket = {
  sendMessage: (jid: string, content: { text: string }) => Promise<unknown>;
  logout: () => Promise<void>;
  ev: { on: (event: string, cb: (...args: unknown[]) => void) => void };
  ws: { readyState: number };
};

type BaileysAuthState = {
  state: unknown;
  saveCreds: () => void;
  /** Returns a snapshot of the in-memory key store for serialization. */
  getKeysSnapshot?: () => Record<string, Record<string, unknown>>;
};

type SessionEntry = {
  socket: BaileysSocket;
  connectionId: string;
  state: BaileysAuthState;
  onSessionSaved?: (encryptedJson: string) => Promise<void>;
  status: 'waiting_qr' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  reconnectCount: number;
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
      onInbound?: (msg: IncomingChannelMessage) => Promise<void>;
    },
  ): Promise<void> {
    // If already connected, fire onConnected immediately
    const existingSession = this.sessions.get(connectionId);
    if (existingSession?.status === 'connected') {
      onConnected();
      return;
    }

    // Lazy-load Baileys to avoid import issues at startup
     
    const { default: makeWASocket, DisconnectReason } = require('@whiskeysockets/baileys') as {
      default: (opts: unknown) => BaileysSocket;
      DisconnectReason: Record<string, number>;
    };

    // Always use in-memory auth state so Signal keys can be serialized to DB.
    // useMultiFileAuthState (filesystem) loses keys on container restart.
    let authState: BaileysAuthState;
    if (options?.savedAuthState) {
      const saved = options.savedAuthState as Record<string, unknown>;
      const keysObj = saved['keys'] as Record<string, unknown> | undefined;
      if (typeof keysObj?.['get'] === 'function') {
        // Live in-process state (from same-session reconnect after 515) — use directly.
        // These objects already have proper Baileys methods; re-wrapping through JSON destroys them.
        authState = { state: saved, saveCreds: () => {} };
      } else {
        // Deserialized state from DB (creds+keys as plain JSON, no methods) — rebuild properly.
        authState = await this.buildMemoryAuthState(options.savedAuthState);
      }
    } else {
      // No saved state → build blank in-memory state with fresh creds (triggers QR).
      authState = await this.buildMemoryAuthState(null);
    }

    const socket = makeWASocket({
      auth: authState.state,
      printQRInTerminal: false,
      logger: this.makeBaileysLogger(),
      browser: ['WhatsApp Web', 'Chrome', '125.0.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      connectTimeoutMs: 60_000,
      keepAliveIntervalMs: 15_000,
      retryRequestDelayMs: 2_000,
      qrTimeout: 60_000,
    });

    const entry: SessionEntry = {
      socket,
      connectionId,
      state: authState,
      onSessionSaved: options?.onSessionSaved,
      status: 'waiting_qr',
      reconnectCount: existingSession?.reconnectCount ?? 0,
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

      if (connection === 'connecting') {
        entry.status = 'connecting';
        this.logger.log(`WA Web ${connectionId} connecting (QR scanned, awaiting handshake)`);
      }

      if (connection === 'open') {
        entry.status = 'connected';
        entry.reconnectCount = 0;
        this.logger.log(`WA Web connected: ${connectionId}`);

        // Persist session — serialize creds AND Signal keys so the session survives restarts.
        // Saving only creds (prior behavior) left keys empty on restore, causing WhatsApp to
        // expire the session and require a new QR scan.
        if (entry.onSessionSaved) {
          try {
            const state = authState.state as { creds: unknown };
            const keysSnapshot = authState.getKeysSnapshot?.() ?? {};
            const authJson = JSON.stringify({ creds: state.creds, keys: keysSnapshot });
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
        this.logger.warn(`WA Web ${connectionId} closed statusCode=${statusCode} reconnect=${shouldReconnect} prevStatus=${entry.status}`);

        if (shouldReconnect) {
          entry.reconnectCount += 1;
          // After 5 failed reconnects without ever reaching 'connected', treat as bad session
          if (entry.reconnectCount > 5 && entry.status !== 'connected') {
            entry.status = 'error';
            this.sessions.delete(connectionId);
            onError(new Error('WhatsApp session could not be restored — QR scan required'));
            return;
          }
          entry.status = 'reconnecting';
          // After QR scan, WhatsApp sends 515 (restartRequired) before firing 'open'.
          // creds.update fires BEFORE this close event, so authState.state already holds
          // the scan credentials. Pass them so the reconnect skips QR and goes straight to open.
          const credentialsSnapshot = authState.state;
          setTimeout(() => {
            if (this.sessions.has(connectionId)) {
              void this.requestQr(connectionId, onQr, onConnected, onError, {
                ...options,
                savedAuthState: credentialsSnapshot,
              });
            }
          }, 3_000);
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
          const state = authState.state as { creds: unknown };
          const keysSnapshot = authState.getKeysSnapshot?.() ?? {};
          const authJson = JSON.stringify({ creds: state.creds, keys: keysSnapshot });
          const toEncrypt = options?.encryptFn ? options.encryptFn(authJson) : authJson;
          await entry.onSessionSaved(toEncrypt);
        } catch (err) {
          this.logger.error(`Failed to update WA Web session: ${err}`);
        }
      }
    });

    if (options?.onInbound) {
      const onInbound = options.onInbound;
      socket.ev.on('messages.upsert', async (upsert: unknown) => {
        const { messages, type } = upsert as { messages: unknown[]; type: string };
        if (type !== 'notify') return;
        for (const raw of messages) {
          const m = raw as {
            key?: { id?: string; remoteJid?: string; fromMe?: boolean };
            message?: { conversation?: string; extendedTextMessage?: { text?: string } };
            messageTimestamp?: number | { low?: number };
          };
          if (m.key?.fromMe) continue; // skip our own echoed messages
          const jid = m.key?.remoteJid ?? '';
          if (!jid) continue;
          // skip groups, newsletters, broadcasts and status updates
          if (jid.endsWith('@g.us') || jid.endsWith('@newsletter') || jid.endsWith('@broadcast') || jid === 'status@broadcast') continue;
          const text = m.message?.conversation
            ?? m.message?.extendedTextMessage?.text
            ?? '';
          // Log the message type for debugging non-text messages
          const msgTypes = m.message ? Object.keys(m.message).join(',') : 'none';
          if (!text) {
            this.logger.debug(`WA Web skipping empty-text message from=${jid} types=${msgTypes} msgId=${m.key?.id}`);
            continue;
          }
          const ts = typeof m.messageTimestamp === 'number'
            ? m.messageTimestamp
            : (m.messageTimestamp?.low ?? Math.floor(Date.now() / 1000));
          const inbound: IncomingChannelMessage = {
            id: m.key?.id ?? `wa-${Date.now()}`,
            provider: 'whatsapp_web',
            tenantId: '',  // filled by routeInboundFromGateway via account lookup
            connectionId,
            from: jid,
            to: connectionId,
            type: 'text',
            text,
            timestamp: new Date(ts * 1000),
          };
          this.logger.log(`WA Web inbound from=${inbound.from} msgId=${inbound.id} text="${text.substring(0,50)}"`);
          try { await onInbound(inbound); } catch (err) { this.logger.error(`Inbound handler error: ${err}`); }
        }
      });
    }
  }

  getStatus(connectionId: string): 'waiting_qr' | 'connecting' | 'connected' | 'reconnecting' | 'error' | 'disconnected' {
    return this.sessions.get(connectionId)?.status ?? 'disconnected';
  }

  private makeBaileysLogger(): unknown {
    // Returns a fully-recursive logger that proxies warn/error to NestJS logger
    // Baileys calls child() at multiple levels — returning {} causes silent crashes
    const parentLogger = this.logger;
    const make = (): unknown => ({
      level: 'warn',
      trace: () => {}, debug: () => {}, info: () => {},
      warn: (...args: unknown[]) => parentLogger.warn(`[Baileys] ${args.join(' ')}`),
      error: (...args: unknown[]) => parentLogger.error(`[Baileys] ${args.join(' ')}`),
      fatal: (...args: unknown[]) => parentLogger.error(`[Baileys FATAL] ${args.join(' ')}`),
      child: make,
    });
    return make();
  }

  private toJid(phone: string): string {
    // If already a full JID (contains @), use it directly
    if (phone.includes('@')) return phone;
    const digits = phone.replace(/\D/g, '');
    return `${digits}@s.whatsapp.net`;
  }

  private async buildMemoryAuthState(savedState: unknown): Promise<BaileysAuthState> {
    // Baileys auth state: creds (serializable) + keys (SignalKeyStore with async get/set).
    // We persist BOTH so the session survives container restarts without requiring a new QR scan.
    const reviver = (_: string, v: unknown) => {
      if (v && typeof v === 'object' && (v as Record<string, unknown>)['type'] === 'Buffer' && Array.isArray((v as Record<string, unknown>)['data'])) {
        return Buffer.from((v as { data: number[] }).data);
      }
      return v;
    };

    let parsed: { creds?: unknown; keys?: Record<string, Record<string, unknown>> } = {};
    if (savedState !== null && savedState !== undefined) {
      const json = typeof savedState === 'string' ? savedState : JSON.stringify(savedState);
      parsed = JSON.parse(json, reviver) as typeof parsed;
    }

    // For a fresh session (no saved state), generate new Baileys credentials — this triggers QR.
    let creds = parsed.creds;
    if (!creds) {
      const { initAuthCreds } = require('@whiskeysockets/baileys') as { initAuthCreds: () => unknown };
      creds = initAuthCreds();
    }

    // Seed the key store from persisted key data, or start empty for a fresh session.
    const keyStore: Record<string, Record<string, unknown>> = parsed.keys ?? {};

    const keys = {
      get: async (type: string, ids: string[]) => {
        const result: Record<string, unknown> = {};
        for (const id of ids) result[id] = keyStore[type]?.[id];
        return result;
      },
      set: async (data: Record<string, Record<string, unknown>>) => {
        for (const [type, entries] of Object.entries(data)) {
          keyStore[type] = keyStore[type] ?? {};
          for (const [id, value] of Object.entries(entries)) {
            if (value !== null && value !== undefined) keyStore[type][id] = value;
            else delete keyStore[type][id];
          }
        }
      },
    };

    return {
      state: { creds, keys },
      saveCreds: () => { /* Baileys mutates state.creds in place; captured via creds.update */ },
      getKeysSnapshot: () => JSON.parse(JSON.stringify(keyStore)) as Record<string, Record<string, unknown>>,
    };
  }
}
