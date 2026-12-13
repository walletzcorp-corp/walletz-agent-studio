'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Smartphone, Plus, Loader2, Copy, Check, KeyRound, Trash2, ExternalLink, ShieldCheck, AlertTriangle, Lock, Webhook, Bot, QrCode, Zap, Building2,
} from 'lucide-react';
import { useAuth } from '../../../../hooks/use-auth';
import { agentsApi, type Agent } from '../../../../lib/agents-api';
import { whatsappApi, type WebhookSetup, type WhatsappAccount, type AvailableProviders } from '../../../../lib/whatsapp-api';
import { apiErrorMessage, plansApi, type TenantPlanSummary } from '../../../../lib/studio-api';
import { WhatsappSendStatus } from '../../../../components/whatsapp-health';
import { useConfirm } from '../../../../components/confirm-dialog';

const input = 'w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary/50';

const STATUS: Record<WhatsappAccount['status'], { label: string; className: string }> = {
  connected: { label: 'Conectado', className: 'badge-success' },
  pending: { label: 'Pendente', className: 'badge-warning' },
  disconnected: { label: 'Desconectado', className: 'bg-surface-2 text-muted-foreground border border-border' },
  suspended: { label: 'Suspenso', className: 'badge-danger' },
  error: { label: 'Erro / Token expirado', className: 'badge-danger' },
  waiting_qr: { label: 'Aguardando QR', className: 'badge-warning' },
  reconnecting: { label: 'Reconectando…', className: 'badge-warning' },
};

// ─── QR Code Connect Form ────────────────────────────────────────────────────

function QrConnectForm({
  tenantId, agents, onDone, onCancel,
}: {
  tenantId: string;
  agents: Agent[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const [agentId, setAgentId] = useState(agents.find((a) => a.status === 'published')?.id ?? '');
  const [displayName, setDisplayName] = useState('');
  const [step, setStep] = useState<'config' | 'qr'>('config');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [qrData, setQrData] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'waiting' | 'connected' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);

  const startQr = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const { data } = await whatsappApi.connectWhatsappWeb(tenantId, {
        ...(agentId ? { agentId } : {}),
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
      });
      setAccountId(data.accountId);
      setStep('qr');
      setStatus('waiting');
      startSse(data.accountId);
    } catch (err) {
      setErrorMsg(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const startSse = (accId: string) => {
    // Get token from storage for SSE auth — appended as query param (EventSource cannot send headers)
    const token = typeof window !== 'undefined' ? localStorage.getItem('accessToken') : null;
    const apiBase = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api';
    const url = `${apiBase}/v1/tenants/${tenantId}/whatsapp/accounts/${accId}/qr${token ? `?token=${encodeURIComponent(token)}` : ''}`;
    const es = new EventSource(url);
    eventSourceRef.current = es;

    es.addEventListener('qr', (e) => {
      const parsed = JSON.parse((e as MessageEvent<string>).data) as { data: string };
      setQrData(parsed.data);
      setStatus('waiting');
      void renderQr(parsed.data);
    });

    es.addEventListener('connected', () => {
      setStatus('connected');
      setQrData(null);
      es.close();
      setTimeout(() => { onDone(); }, 1500);
    });

    es.addEventListener('error', (e) => {
      const parsed = JSON.parse((e as MessageEvent<string>).data) as { data: string };
      setStatus('error');
      setErrorMsg(parsed.data);
      es.close();
    });
  };

  const renderQr = async (qrString: string) => {
    try {
      const QRCode = (await import('qrcode')).default;
      const canvas = document.getElementById('qr-canvas') as HTMLCanvasElement | null;
      if (canvas) await QRCode.toCanvas(canvas, qrString, { width: 240, margin: 2 });
    } catch { /* qrcode not available */ }
  };

  useEffect(() => () => { eventSourceRef.current?.close(); }, []);

  if (step === 'config') {
    return (
      <div className="neural-card p-5 space-y-4 border-primary/30">
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <QrCode className="h-4 w-4 text-[#25D366]" /> Conectar por QR Code
          </h3>
          <p className="text-xs text-muted-foreground mt-1">
            Conexão experimental — escaneia o QR pelo WhatsApp → Aparelhos conectados.
          </p>
          <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-neural-warning/10 border border-neural-warning/30 px-2.5 py-1 text-[11px] text-neural-warning font-medium">
            <AlertTriangle className="h-3 w-3" /> Conexão experimental — não equivalente à API oficial
          </div>
        </div>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Nome da conexão</label>
            <input className={input} value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Ex.: WhatsApp Suporte" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground flex items-center gap-1"><Bot className="h-3.5 w-3.5" /> Agente que responde</label>
            <select className={input} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              <option value="">Primeiro agente publicado</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.status !== 'published' ? ' (não publicado)' : ''}</option>)}
            </select>
          </div>
        </div>
        {errorMsg && <p className="text-xs text-neural-danger">{errorMsg}</p>}
        <div className="flex gap-2">
          <button disabled={busy} onClick={startQr} className="btn-primary rounded-lg px-4 py-2.5 text-sm inline-flex items-center gap-2">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <QrCode className="h-4 w-4" />} Gerar QR Code
          </button>
          <button onClick={onCancel} className="btn-ghost rounded-lg px-4 py-2.5 text-sm border border-border">Cancelar</button>
        </div>
      </div>
    );
  }

  return (
    <div className="neural-card p-5 space-y-4 border-primary/30">
      <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
        <QrCode className="h-4 w-4 text-[#25D366]" /> Escaneie o QR Code
      </h3>
      {status === 'connected' ? (
        <div className="flex items-center gap-2 text-sm text-neural-success font-medium">
          <Check className="h-5 w-5" /> Conectado! Carregando…
        </div>
      ) : status === 'error' ? (
        <div className="space-y-2">
          <p className="text-xs text-neural-danger">{errorMsg}</p>
          <button onClick={() => { setStep('config'); setStatus('idle'); }} className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border">Tentar novamente</button>
        </div>
      ) : (
        <>
          <div className="flex flex-col items-center gap-3">
            {qrData ? (
              <canvas id="qr-canvas" className="rounded-lg border border-border" />
            ) : (
              <div className="flex h-[240px] w-[240px] items-center justify-center rounded-lg border border-border bg-surface-1">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            )}
            <div className="text-center space-y-1">
              <p className="text-xs font-medium text-foreground">1. Abra o WhatsApp no seu celular</p>
              <p className="text-xs text-muted-foreground">2. Toque em <strong>Aparelhos conectados</strong> → <strong>Conectar aparelho</strong></p>
              <p className="text-xs text-muted-foreground">3. Escaneie o QR Code acima</p>
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">ID da sessão: <code>{accountId}</code></p>
        </>
      )}
      <button onClick={onCancel} className="btn-ghost rounded-lg px-4 py-2 text-xs border border-border">Cancelar</button>
    </div>
  );
}

// ─── Provider Selector ───────────────────────────────────────────────────────

function ProviderSelector({
  tenantId: _tenantId, agents: _agents, providers, onMeta, onQr, onCancel,
}: {
  tenantId: string;
  agents: Agent[];
  providers: AvailableProviders;
  onMeta: () => void;
  onQr: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="neural-card p-5 space-y-4 border-primary/30">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Como deseja conectar o WhatsApp?</h3>
        <p className="text-xs text-muted-foreground mt-1">Escolha o método de integração.</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {providers.meta_cloud && (
          <button
            onClick={onMeta}
            className="rounded-xl border border-border bg-surface-1 p-4 text-left hover:border-primary/50 hover:bg-surface-2 transition-colors"
          >
            <div className="flex items-center gap-3 mb-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#1877F2]/10">
                <Building2 className="h-5 w-5 text-[#1877F2]" />
              </div>
              <div>
                <p className="text-sm font-semibold text-foreground">Meta Oficial</p>
                <p className="text-[11px] text-neural-success font-medium">Recomendado</p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">API oficial do WhatsApp Cloud. Requer conta Business na Meta. Cobrado pela Meta.</p>
          </button>
        )}
        {providers.whatsapp_web && (
          <button
            onClick={onQr}
            className="rounded-xl border border-border bg-surface-1 p-4 text-left hover:border-primary/50 hover:bg-surface-2 transition-colors"
          >
            <div className="flex items-center gap-3 mb-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#25D366]/10">
                <QrCode className="h-5 w-5 text-[#25D366]" />
              </div>
              <div>
                <p className="text-sm font-semibold text-foreground">QR Code</p>
                <p className="text-[11px] text-neural-warning font-medium">Experimental</p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Conecta via WhatsApp Web. Sem conta Business. Uso em ambiente controlado.</p>
          </button>
        )}
        {providers.bsp && (
          <button disabled className="rounded-xl border border-border bg-surface-1 p-4 text-left opacity-50 cursor-not-allowed">
            <div className="flex items-center gap-3 mb-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-surface-2">
                <Zap className="h-5 w-5 text-muted-foreground" />
              </div>
              <div>
                <p className="text-sm font-semibold text-foreground">Provedor Parceiro (BSP)</p>
                <p className="text-[11px] text-muted-foreground font-medium">Em breve</p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Infobip, 360dialog, Twilio e outros BSPs.</p>
          </button>
        )}
      </div>
      <button onClick={onCancel} className="btn-ghost rounded-lg px-4 py-2 text-xs border border-border">Cancelar</button>
    </div>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex gap-2">
        <code className="flex-1 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs font-mono break-all text-foreground">{value}</code>
        <button
          onClick={() => { void navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
          className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border inline-flex items-center gap-1.5 shrink-0"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-neural-success" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copiado' : 'Copiar'}
        </button>
      </div>
    </div>
  );
}

function WebhookInstructions({ setup }: { setup: WebhookSetup }) {
  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-3">
      <p className="text-sm font-semibold text-foreground flex items-center gap-2"><Webhook className="h-4 w-4 text-primary" /> Configure o webhook no app da Meta</p>
      <ol className="list-decimal pl-4 space-y-1 text-xs text-muted-foreground">
        <li>No <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener noreferrer" className="text-neural-blue hover:underline">painel de apps da Meta</a>, abra o seu app → <strong>WhatsApp → Configuração</strong>.</li>
        <li>Em <strong>Webhook</strong>, clique em Editar e cole a URL de retorno e o token de verificação abaixo.</li>
        <li>Clique em <strong>Verificar e salvar</strong> e, em "Campos do webhook", assine <code>messages</code>.</li>
      </ol>
      <CopyField label="URL de retorno (Callback URL)" value={setup.callbackUrl} />
      <CopyField label="Token de verificação (Verify token)" value={setup.verifyToken} />
      {setup.callbackUrl.includes('localhost') && (
        <p className="text-[11px] text-neural-warning">Esta URL é local: a Meta não alcança localhost. Em produção ela é pública; para testar localmente use um túnel (ex.: cloudflared) e defina PUBLIC_API_URL.</p>
      )}
    </div>
  );
}

function ConnectForm({
  tenantId, agents, onDone, onCancel,
}: {
  tenantId: string;
  agents: Agent[];
  onDone: (setup: WebhookSetup, note: string) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState({ phoneNumberId: '', wabaId: '', appId: '', appSecret: '', accessToken: '', agentId: agents.find((a) => a.status === 'published')?.id ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const ready = v.phoneNumberId && v.wabaId && v.appId && v.appSecret && v.accessToken;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await whatsappApi.connectAccount(tenantId, {
        phoneNumberId: v.phoneNumberId.trim(),
        wabaId: v.wabaId.trim(),
        appId: v.appId.trim(),
        appSecret: v.appSecret.trim(),
        accessToken: v.accessToken.trim(),
        ...(v.agentId ? { agentId: v.agentId } : {}),
      });
      const notes = [
        data.subscribed ? 'App inscrito na conta WhatsApp Business.' : 'Não foi possível inscrever o app na WABA automaticamente; confira as permissões do token.',
        data.tokenExpiresAt ? `Atenção: este token expira em ${new Date(data.tokenExpiresAt).toLocaleString('pt-BR')}. Use um token permanente de Usuário do Sistema.` : 'Token permanente.',
      ];
      onDone(data.webhook, notes.join(' '));
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="neural-card p-5 space-y-4 border-primary/30">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Conectar com o app Meta da sua empresa</h3>
        <p className="text-xs text-muted-foreground mt-1">
          Use a API oficial do WhatsApp (Cloud API) com a sua conta Meta. As mensagens são cobradas pela Meta na sua conta.
        </p>
      </div>

      <details className="rounded-lg border border-border bg-surface-1 p-3 text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">Onde encontro esses dados?</summary>
        <ol className="list-decimal pl-4 mt-2 space-y-1">
          <li>Em <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener noreferrer" className="text-neural-blue hover:underline">developers.facebook.com/apps</a>, crie (ou abra) um app do tipo <strong>Empresa</strong> e adicione o produto <strong>WhatsApp</strong>.</li>
          <li><strong>App ID</strong> e <strong>App Secret</strong>: Configurações do app → Básico.</li>
          <li><strong>Phone Number ID</strong> e <strong>WABA ID</strong>: WhatsApp → Configuração da API.</li>
          <li><strong>Token permanente</strong>: no <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noopener noreferrer" className="text-neural-blue hover:underline">Gerenciador de Negócios → Usuários do sistema</a>, crie um usuário (Admin), atribua o app e a conta WhatsApp e gere um token sem expiração com <code>whatsapp_business_messaging</code> e <code>whatsapp_business_management</code>.</li>
        </ol>
      </details>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">Phone Number ID</label>
          <input className={`${input} font-mono`} value={v.phoneNumberId} onChange={set('phoneNumberId')} inputMode="numeric" placeholder="1234567890…" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">WABA ID (conta do WhatsApp Business)</label>
          <input className={`${input} font-mono`} value={v.wabaId} onChange={set('wabaId')} inputMode="numeric" placeholder="1029384756…" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">App ID</label>
          <input className={`${input} font-mono`} value={v.appId} onChange={set('appId')} inputMode="numeric" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">App Secret</label>
          <input className={`${input} font-mono`} type="password" autoComplete="off" value={v.appSecret} onChange={set('appSecret')} />
        </div>
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium text-muted-foreground">Token de acesso permanente</label>
        <input className={`${input} font-mono`} type="password" autoComplete="off" value={v.accessToken} onChange={set('accessToken')} placeholder="EAAG…" />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium text-muted-foreground">Agente que responde neste número</label>
        <select className={input} value={v.agentId} onChange={set('agentId')}>
          <option value="">Primeiro agente publicado</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.status !== 'published' ? ' (não publicado)' : ''}</option>)}
        </select>
      </div>

      <p className="text-[11px] text-muted-foreground flex items-start gap-1.5">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-px text-neural-success" />
        Validamos tudo na Meta antes de salvar (token, App Secret, número e conta). Token e App Secret ficam criptografados e nunca são exibidos de novo.
      </p>
      {error && <p className="text-xs text-neural-danger">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy || !ready} onClick={submit} className="btn-primary rounded-lg px-4 py-2.5 text-sm inline-flex items-center gap-2">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} Validar e conectar
        </button>
        <button onClick={onCancel} className="btn-ghost rounded-lg px-4 py-2.5 text-sm border border-border">Cancelar</button>
      </div>
    </div>
  );
}

function AccountCard({
  tenantId, account, agents, onChanged,
}: {
  tenantId: string;
  account: WhatsappAccount;
  agents: Agent[];
  onChanged: () => void;
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [setup, setSetup] = useState<WebhookSetup | null>(null);
  const [rotating, setRotating] = useState(false);
  const [cred, setCred] = useState({ appId: '', accessToken: '', appSecret: '' });
  const [showingQr, setShowingQr] = useState(false);
  const [qrData, setQrData] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState<'waiting' | 'connected' | 'error'>('waiting');
  const [qrError, setQrError] = useState<string | null>(null);
  const qrEsRef = useRef<EventSource | null>(null);
  const status = STATUS[account.status];
  const isClient = account.credentialSource === 'client';
  const isWebQr = account.provider === 'whatsapp_web';

  const openQr = () => {
    setShowingQr(true);
    setQrData(null);
    setQrStatus('waiting');
    setQrError(null);
    const token = typeof window !== 'undefined' ? localStorage.getItem('accessToken') : null;
    const apiBase = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api';
    const url = `${apiBase}/v1/tenants/${tenantId}/whatsapp/accounts/${account.id}/qr${token ? `?token=${encodeURIComponent(token)}` : ''}`;
    const es = new EventSource(url);
    qrEsRef.current = es;
    es.addEventListener('qr', (e) => {
      const parsed = JSON.parse((e as MessageEvent<string>).data) as { data: string };
      setQrData(parsed.data);
      // renderQrCanvas is called via useEffect after React renders the canvas element
    });
    es.addEventListener('connected', () => {
      setQrStatus('connected');
      es.close();
      setTimeout(() => { setShowingQr(false); onChanged(); }, 1500);
    });
    es.addEventListener('error', (e) => {
      const rawData = (e as MessageEvent<string>).data;
      if (!rawData) {
        setQrStatus('error');
        setQrError('Conexão perdida. Feche e tente novamente.');
        es.close();
        return;
      }
      const parsed = JSON.parse(rawData) as { data: string };
      setQrStatus('error');
      setQrError(parsed.data);
      es.close();
    });
  };

  const renderQrCanvas = async (qrString: string, canvasId: string) => {
    try {
      const QRCode = (await import('qrcode')).default;
      const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
      if (canvas) await QRCode.toCanvas(canvas, qrString, { width: 240, margin: 2 });
    } catch { /* ignore */ }
  };

  useEffect(() => () => { qrEsRef.current?.close(); }, []);

  // Draw QR canvas after React renders the canvas element
  useEffect(() => {
    if (qrData && showingQr) {
      void renderQrCanvas(qrData, `qr-canvas-${account.id}`);
    }
  }, [qrData, showingQr, account.id]);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ ok: true, text });
      onChanged();
    } catch (err) {
      setMsg({ ok: false, text: apiErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="neural-card p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#25D366]/10 text-[#25D366]"><Smartphone className="h-5 w-5" /></div>
          <div>
            <p className="text-sm font-semibold text-foreground">{account.phoneNumber ?? account.phoneNumberId}</p>
            <p className="text-xs text-muted-foreground">
              {account.displayName ?? 'Sem nome verificado'} · {isClient ? 'App Meta da sua empresa' : 'App Walletz (Embedded Signup)'}
            </p>
          </div>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${status.className}`}>{status.label}</span>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1 min-w-[240px] flex-1">
          <label className="text-xs font-medium text-muted-foreground flex items-center gap-1"><Bot className="h-3.5 w-3.5" /> Agente que responde</label>
          <select
            className={input}
            value={account.agentId ?? ''}
            disabled={busy}
            onChange={(e) => void run(async () => {
              await whatsappApi.setAgent(tenantId, account.id, e.target.value || null);
              return 'Agente atualizado.';
            })}
          >
            <option value="">Primeiro agente publicado</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.status !== 'published' ? ' (não publicado)' : ''}</option>)}
          </select>
        </div>
      </div>

      {account.status === 'connected' && <WhatsappSendStatus tenantId={tenantId} account={account} />}

      {setup && <WebhookInstructions setup={setup} />}

      {/* Inline QR display for waiting_qr accounts */}
      {showingQr && isWebQr && (
        <div className="rounded-lg border border-primary/30 bg-surface-1 p-4 space-y-3">
          {qrStatus === 'connected' ? (
            <div className="flex items-center gap-2 text-sm text-neural-success font-medium">
              <Check className="h-5 w-5" /> Conectado! Carregando…
            </div>
          ) : qrStatus === 'error' ? (
            <div className="space-y-2">
              <p className="text-xs text-neural-danger">{qrError}</p>
              <button onClick={openQr} className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border">Tentar novamente</button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3">
              {qrData ? (
                <canvas id={`qr-canvas-${account.id}`} className="rounded-lg border border-border" />
              ) : (
                <div className="flex h-[240px] w-[240px] items-center justify-center rounded-lg border border-border bg-surface-2">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              )}
              <div className="text-center space-y-1">
                <p className="text-xs font-medium text-foreground">1. Abra o WhatsApp no seu celular</p>
                <p className="text-xs text-muted-foreground">2. Toque em <strong>Aparelhos conectados</strong> → <strong>Conectar aparelho</strong></p>
                <p className="text-xs text-muted-foreground">3. Escaneie o QR Code acima</p>
              </div>
              <button onClick={() => { qrEsRef.current?.close(); setShowingQr(false); }} className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border">Fechar QR</button>
            </div>
          )}
        </div>
      )}

      {rotating && (
        <div className="rounded-lg border border-border bg-surface-1 p-3 space-y-2">
          <p className="text-xs text-muted-foreground">Informe o App ID e o que deseja trocar. A nova credencial é validada na Meta antes de substituir a atual.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input className={`${input} font-mono`} placeholder="App ID" value={cred.appId} onChange={(e) => setCred({ ...cred, appId: e.target.value })} />
            <input className={`${input} font-mono`} type="password" autoComplete="off" placeholder="Novo token (opcional)" value={cred.accessToken} onChange={(e) => setCred({ ...cred, accessToken: e.target.value })} />
            <input className={`${input} font-mono`} type="password" autoComplete="off" placeholder="Novo App Secret (opcional)" value={cred.appSecret} onChange={(e) => setCred({ ...cred, appSecret: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <button
              disabled={busy || !cred.appId || (!cred.accessToken && !cred.appSecret && isClient)}
              onClick={() => void run(async () => {
                await whatsappApi.updateCredentials(tenantId, account.id, {
                  appId: cred.appId.trim(),
                  ...(cred.accessToken.trim() ? { accessToken: cred.accessToken.trim() } : {}),
                  ...(cred.appSecret.trim() ? { appSecret: cred.appSecret.trim() } : {}),
                });
                setRotating(false);
                setCred({ appId: '', accessToken: '', appSecret: '' });
                return 'Credenciais validadas e atualizadas.';
              })}
              className="btn-primary rounded-lg px-4 py-2 text-sm"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Validar e salvar'}
            </button>
            <button onClick={() => setRotating(false)} className="btn-ghost rounded-lg px-4 py-2 text-sm border border-border">Cancelar</button>
          </div>
        </div>
      )}

      {msg && <p className={`text-xs ${msg.ok ? 'text-neural-success' : 'text-neural-danger'}`}>{msg.text}</p>}

      <div className="flex flex-wrap gap-2">
        {isWebQr && (account.status === 'waiting_qr' || account.status === 'disconnected') && (
          <button
            disabled={busy || showingQr}
            onClick={openQr}
            className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border inline-flex items-center gap-1.5"
          >
            <QrCode className="h-3.5 w-3.5" /> {showingQr ? 'Aguardando QR…' : 'Mostrar QR Code'}
          </button>
        )}
        {isClient && (
          <button
            disabled={busy}
            onClick={() => void run(async () => {
              setSetup(setup ? null : (await whatsappApi.webhookSetup(tenantId, account.id)).data);
            })}
            className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border inline-flex items-center gap-1.5"
          >
            <Webhook className="h-3.5 w-3.5" /> {setup ? 'Ocultar webhook' : 'Ver dados do webhook'}
          </button>
        )}
        {!isWebQr && (
          <button disabled={busy} onClick={() => setRotating(true)} className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border inline-flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5" /> {isClient ? 'Trocar token / App Secret' : 'Usar app da minha empresa'}
          </button>
        )}
        <button
          disabled={busy}
          onClick={async () => {
            if (!(await confirm({ title: 'Desconectar este número?', description: 'O agente deixa de responder por ele. Você pode conectar de novo depois.', action: 'Desconectar' }))) return;
            void run(async () => { await whatsappApi.disconnectAccount(tenantId, account.id); });
          }}
          className="btn-ghost rounded-lg px-3 py-2 text-xs border border-neural-danger/40 text-neural-danger inline-flex items-center gap-1.5"
        >
          <Trash2 className="h-3.5 w-3.5" /> Desconectar
        </button>
      </div>
    </div>
  );
}

export default function WhatsappPage() {
  const { tenantId } = useAuth();
  const [accounts, setAccounts] = useState<WhatsappAccount[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [plan, setPlan] = useState<TenantPlanSummary | null>(null);
  const [providers, setProviders] = useState<AvailableProviders>({ meta_cloud: true, whatsapp_web: false, bsp: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connectStep, setConnectStep] = useState<'none' | 'pick-provider' | 'meta' | 'qr'>('none');
  const [justConnected, setJustConnected] = useState<{ setup: WebhookSetup; note: string } | null>(null);

  const load = useCallback(async () => {
    if (!tenantId) return;
    try {
      const [p, a] = await Promise.all([plansApi.summary(tenantId), agentsApi.list(tenantId)]);
      setPlan(p.data);
      setAgents(a.data.filter((x) => x.status !== 'archived'));
      if (p.data.enabledFeatures.whatsapp) {
        const [accs, prov] = await Promise.all([
          whatsappApi.listAccounts(tenantId),
          whatsappApi.getAvailableProviders(tenantId).catch(() => ({ data: { meta_cloud: true, whatsapp_web: false, bsp: false } })),
        ]);
        setAccounts(accs.data);
        setProviders(prov.data);
      }
    } catch (err) {
      setError(apiErrorMessage(err, 'Não foi possível carregar o WhatsApp.'));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => { void load(); }, [load]);

  const enabled = plan?.enabledFeatures.whatsapp ?? false;
  const limit = plan?.plan.limits.whatsappNumbers ?? 0;
  const embeddedAvailable = Boolean(process.env.NEXT_PUBLIC_META_APP_ID) && !process.env.NEXT_PUBLIC_META_APP_ID?.startsWith('AGUARDANDO');
  const canAddMore = enabled && connectStep === 'none' && accounts.length < limit;

  return (
    <div className="page-container space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-display font-semibold text-foreground">WhatsApp</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">Conecte o WhatsApp da sua empresa e escolha o agente que responde. <Link href="/docs/whatsapp" target="_blank" className="text-neural-blue hover:underline">Guia passo a passo</Link></p>
        </div>
        {canAddMore && (
          <button
            onClick={() => {
              setJustConnected(null);
              setConnectStep(providers.whatsapp_web ? 'pick-provider' : 'meta');
            }}
            className="btn-primary rounded-lg px-4 py-2.5 text-sm inline-flex items-center gap-2"
          >
            <Plus className="h-4 w-4" /> Adicionar conexão
          </button>
        )}
        {enabled && connectStep === 'none' && limit > 0 && accounts.length >= limit && (
          <p className="max-w-xs text-xs text-muted-foreground">
            Limite do plano {plan?.plan.name}: {limit === 1 ? '1 número' : `${limit} números`}. Para conectar outro telefone, desconecte o atual.
          </p>
        )}
      </div>

      {error && <div className="rounded-lg border border-neural-danger/40 bg-neural-danger/5 p-3 text-sm text-neural-danger">{error}</div>}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div>
      ) : !enabled ? (
        <div className="neural-card p-8 text-center space-y-2">
          <Lock className="h-7 w-7 text-muted-foreground mx-auto" />
          <p className="text-sm font-semibold text-foreground">WhatsApp não está no plano {plan?.plan.name}</p>
          <p className="text-xs text-muted-foreground">Disponível a partir do Pro (1 número). <Link href="/billing" className="text-neural-blue hover:underline">Ver planos</Link></p>
        </div>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Conexões: {accounts.length} de {limit} no plano {plan?.plan.name}.
          </p>

          {justConnected && (
            <div className="space-y-2">
              <div className="rounded-lg border border-neural-success/40 bg-neural-success/5 p-3 text-sm text-foreground flex items-start gap-2">
                <Check className="h-4 w-4 text-neural-success shrink-0 mt-0.5" /> Número conectado. {justConnected.note}
              </div>
              <WebhookInstructions setup={justConnected.setup} />
            </div>
          )}

          {/* Provider selector */}
          {connectStep === 'pick-provider' && tenantId && (
            <ProviderSelector
              tenantId={tenantId}
              agents={agents}
              providers={providers}
              onMeta={() => setConnectStep('meta')}
              onQr={() => setConnectStep('qr')}
              onCancel={() => setConnectStep('none')}
            />
          )}

          {/* Meta Cloud form */}
          {connectStep === 'meta' && tenantId && (
            <ConnectForm
              tenantId={tenantId}
              agents={agents}
              onCancel={() => setConnectStep('none')}
              onDone={(setup, note) => { setConnectStep('none'); setJustConnected({ setup, note }); void load(); }}
            />
          )}

          {/* QR Code form */}
          {connectStep === 'qr' && tenantId && (
            <QrConnectForm
              tenantId={tenantId}
              agents={agents}
              onDone={() => { setConnectStep('none'); void load(); }}
              onCancel={() => setConnectStep('none')}
            />
          )}

          {accounts.length === 0 && connectStep === 'none' && (
            <div className="neural-card p-8 text-center space-y-2">
              <Smartphone className="h-7 w-7 text-[#25D366] mx-auto" />
              <p className="text-sm font-semibold text-foreground">Nenhuma conexão configurada</p>
              <p className="text-xs text-muted-foreground">Clique em "Adicionar conexão" para conectar via Meta Oficial ou QR Code.</p>
            </div>
          )}

          <div className="space-y-3">
            {accounts.map((a) => tenantId && <AccountCard key={a.id} tenantId={tenantId} account={a} agents={agents} onChanged={load} />)}
          </div>

          {agents.every((a) => a.status !== 'published') && accounts.length > 0 && (
            <p className="text-xs text-neural-warning inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5" /> Nenhum agente publicado: o número recebe mensagens, mas publique um agente para responder automaticamente.
            </p>
          )}

          {embeddedAvailable && (
            <p className="text-xs text-muted-foreground">
              Prefere usar o app da Walletz? <Link href="/canais/whatsapp/embedded" className="text-neural-blue hover:underline inline-flex items-center gap-1">Conectar via Embedded Signup <ExternalLink className="h-3 w-3" /></Link>
            </p>
          )}
        </>
      )}
    </div>
  );
}
