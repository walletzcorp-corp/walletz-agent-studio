'use client';

import { useCallback, useEffect, useState } from 'react';
import { Instagram, Plus, Trash2, Bot, AlertTriangle, ExternalLink, CheckCircle2, Loader2 } from 'lucide-react';
import { useAuth } from '../../../../hooks/use-auth';
import { agentsApi, type Agent } from '../../../../lib/agents-api';
import { metaSocialApi, type MetaSocialAccount, type OAuthPage } from '../../../../lib/meta-social-api';
import { apiErrorMessage } from '../../../../lib/studio-api';
import { useConfirm } from '../../../../components/confirm-dialog';

const STATUS: Record<MetaSocialAccount['status'], { label: string; className: string }> = {
  connected: { label: 'Conectado', className: 'badge-success' },
  pending: { label: 'Pendente', className: 'badge-warning' },
  disconnected: { label: 'Desconectado', className: 'bg-surface-2 text-muted-foreground border border-border' },
  error: { label: 'Erro', className: 'badge-danger' },
  token_expired: { label: 'Token expirado', className: 'badge-danger' },
};

const META_PERMISSIONS = [
  'instagram_basic',
  'instagram_manage_messages',
  'pages_show_list',
  'pages_read_engagement',
  'pages_messaging',
].join(',');

const REDIRECT_URI = typeof window !== 'undefined'
  ? `${window.location.origin}/agent-studio/canais/instagram/callback`
  : '';

function buildOAuthUrl(appId: string): string {
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: REDIRECT_URI,
    scope: META_PERMISSIONS,
    response_type: 'code',
    state: crypto.randomUUID(),
  });
  return `https://www.facebook.com/dialog/oauth?${params.toString()}`;
}

// ─── Account card ────────────────────────────────────────────────────────────

function AccountCard({
  account,
  agents,
  onAgentChange,
  onDisconnect,
}: {
  account: MetaSocialAccount;
  agents: Agent[];
  onAgentChange: (accountId: string, agentId: string | null) => Promise<void>;
  onDisconnect: (accountId: string) => Promise<void>;
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);

  const handleAgentChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    setBusy(true);
    try {
      await onAgentChange(account.id, e.target.value || null);
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    const ok = await confirm({
      title: 'Desconectar Instagram',
      description: `Remover a conta @${account.username ?? account.accountName ?? account.accountId}? A Luna deixará de receber e responder mensagens neste Instagram.`,
      action: 'Desconectar',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await onDisconnect(account.id);
    } finally {
      setBusy(false);
    }
  };

  const s = STATUS[account.status];

  return (
    <div className="rounded-xl border border-border bg-surface-1 p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-pink-500 to-purple-600 text-white">
            <Instagram size={20} />
          </span>
          <div>
            <p className="font-semibold text-foreground">
              {account.username ? `@${account.username}` : (account.accountName ?? account.accountId)}
            </p>
            <p className="text-xs text-muted-foreground">Instagram · ID {account.accountId}</p>
          </div>
        </div>
        <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${s.className}`}>
          {s.label}
        </span>
      </div>

      {/* Agent selector */}
      <div>
        <label className="block text-xs font-medium text-muted-foreground mb-1.5">
          <Bot size={12} className="inline mr-1" />
          Agente que responde
        </label>
        <select
          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50 disabled:opacity-50"
          value={account.agentId ?? ''}
          onChange={handleAgentChange}
          disabled={busy}
        >
          <option value="">— Primeiro agente publicado —</option>
          {agents.filter((a) => a.status === 'published').map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </div>

      {account.lastWebhookAt && (
        <p className="text-xs text-muted-foreground">
          Último webhook: {new Date(account.lastWebhookAt).toLocaleString('pt-BR')}
        </p>
      )}

      <div className="flex justify-end">
        <button
          onClick={handleDisconnect}
          disabled={busy}
          className="flex items-center gap-1.5 rounded-lg border border-danger/40 px-3 py-1.5 text-sm text-danger hover:bg-danger/5 disabled:opacity-50 transition-colors"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
          Desconectar
        </button>
      </div>
    </div>
  );
}

// ─── Connect form ─────────────────────────────────────────────────────────────

function ConnectForm({
  tenantId,
  agents,
  onDone,
  onCancel,
}: {
  tenantId: string;
  agents: Agent[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const appId = process.env.NEXT_PUBLIC_META_APP_ID ?? '';
  const [step, setStep] = useState<'info' | 'pick_page'>('info');
  const [pages, setPages] = useState<OAuthPage[]>([]);
  const [agentId, setAgentId] = useState(agents.find((a) => a.status === 'published')?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // After Meta redirects back with ?code=..., parse URL and exchange
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (!code) return;

    // Remove code from URL without navigating
    const url = new URL(window.location.href);
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    window.history.replaceState({}, '', url.toString());

    setBusy(true);
    setError(null);
    metaSocialApi
      .oauthCallback(code, `${window.location.origin}/agent-studio/canais/instagram/callback`)
      .then((res) => {
        const igPages = res.data.pages.filter((p) => p.instagramAccountId);
        if (igPages.length === 0) {
          setError('Nenhuma conta profissional do Instagram encontrada vinculada às suas Páginas do Facebook. Certifique-se de usar uma conta Business ou Creator.');
          return;
        }
        setPages(res.data.pages);
        setStep('pick_page');
      })
      .catch((e) => setError(apiErrorMessage(e)))
      .finally(() => setBusy(false));
  }, []);

  const handleConnect = async (page: OAuthPage) => {
    setBusy(true);
    setError(null);
    try {
      await metaSocialApi.connectInstagram(tenantId, {
        accountId: page.instagramAccountId!,
        accountName: page.name,
        username: page.instagramUsername,
        accessToken: page.accessToken,
        agentId: agentId || undefined,
        permissions: META_PERMISSIONS.split(','),
      });
      onDone();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!appId) {
    return (
      <div className="rounded-xl border border-border bg-surface-1 p-6 space-y-3">
        <AlertTriangle size={20} className="text-warning" />
        <p className="text-sm text-muted-foreground">
          <code>NEXT_PUBLIC_META_APP_ID</code> não está configurado. Configure o Meta App ID nas variáveis de ambiente.
        </p>
      </div>
    );
  }

  if (step === 'pick_page') {
    return (
      <div className="rounded-xl border border-border bg-surface-1 p-6 space-y-4">
        <h3 className="font-semibold">Escolha a conta do Instagram</h3>
        <div className="space-y-2">
          {pages.filter((p) => p.instagramAccountId).map((page) => (
            <button
              key={page.id}
              onClick={() => handleConnect(page)}
              disabled={busy}
              className="w-full flex items-center gap-3 rounded-lg border border-border bg-surface-2 px-4 py-3 text-sm hover:border-primary/50 transition-colors disabled:opacity-50 text-left"
            >
              <Instagram size={18} className="text-pink-500 shrink-0" />
              <div>
                <p className="font-medium">{page.instagramUsername ? `@${page.instagramUsername}` : page.name}</p>
                <p className="text-xs text-muted-foreground">Vinculado à Página: {page.name}</p>
              </div>
            </button>
          ))}
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
        <button onClick={onCancel} className="text-sm text-muted-foreground hover:text-foreground">Cancelar</button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-surface-1 p-6 space-y-5">
      <div>
        <h3 className="font-semibold mb-1">Conectar Instagram</h3>
        <p className="text-sm text-muted-foreground">
          Você será redirecionado para o Meta para autorizar o acesso à conta profissional do Instagram.
        </p>
      </div>

      <div>
        <label className="block text-xs font-medium text-muted-foreground mb-1.5">
          <Bot size={12} className="inline mr-1" />
          Agente que responde
        </label>
        <select
          className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
          value={agentId}
          onChange={(e) => setAgentId(e.target.value)}
        >
          <option value="">— Primeiro agente publicado —</option>
          {agents.filter((a) => a.status === 'published').map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </div>

      <div className="rounded-lg bg-surface-2 border border-border p-3 space-y-1.5">
        <p className="text-xs font-medium text-foreground">Requisitos:</p>
        <ul className="text-xs text-muted-foreground space-y-1">
          <li>• Conta <strong>Business</strong> ou <strong>Creator</strong> do Instagram</li>
          <li>• Conta vinculada a uma Página do Facebook</li>
          <li>• Você deve ser administrador da Página</li>
        </ul>
      </div>

      {error && <p className="text-sm text-danger">{error}</p>}

      <div className="flex gap-2">
        <a
          href={buildOAuthUrl(appId)}
          className="flex-1 flex items-center justify-center gap-2 rounded-lg bg-gradient-to-br from-pink-500 to-purple-600 px-4 py-2.5 text-sm font-medium text-white hover:opacity-90 transition-opacity"
        >
          <Instagram size={16} />
          Conectar com Meta
          <ExternalLink size={12} />
        </a>
        <button
          onClick={onCancel}
          className="rounded-lg border border-border px-4 py-2.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          Cancelar
        </button>
      </div>

      <p className="text-xs text-muted-foreground">
        Permissões solicitadas: mensagens diretas, dados básicos da conta. Tokens são armazenados com criptografia.
      </p>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function InstagramPage() {
  const { tenantId: rawTenantId } = useAuth();
  const tenantId = rawTenantId ?? '';
  const [accounts, setAccounts] = useState<MetaSocialAccount[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const [acc, ag] = await Promise.all([
        metaSocialApi.listInstagram(tenantId),
        agentsApi.list(tenantId),
      ]);
      setAccounts(acc.data);
      setAgents(ag.data);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => { void load(); }, [load]);

  const handleAgentChange = async (accountId: string, agentId: string | null) => {
    await metaSocialApi.setInstagramAgent(tenantId, accountId, agentId);
    await load();
  };

  const handleDisconnect = async (accountId: string) => {
    await metaSocialApi.disconnectInstagram(tenantId, accountId);
    await load();
  };

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-pink-500 to-purple-600 text-white">
            <Instagram size={20} />
          </span>
          <div>
            <h1 className="text-xl font-bold">Instagram</h1>
            <p className="text-sm text-muted-foreground">Conecte uma conta profissional para a Luna responder DMs.</p>
          </div>
        </div>
        {!connecting && (
          <button
            onClick={() => setConnecting(true)}
            className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
          >
            <Plus size={16} />
            Conectar
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-lg bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-danger flex gap-2">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          {error}
        </div>
      )}

      {connecting && (
        <ConnectForm
          tenantId={tenantId}
          agents={agents}
          onDone={() => { setConnecting(false); void load(); }}
          onCancel={() => setConnecting(false)}
        />
      )}

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={24} className="animate-spin text-muted-foreground" />
        </div>
      ) : accounts.length === 0 && !connecting ? (
        <div className="rounded-xl border border-dashed border-border bg-surface-1 p-10 text-center space-y-3">
          <Instagram size={32} className="mx-auto text-muted-foreground/40" />
          <p className="font-medium">Nenhuma conta conectada</p>
          <p className="text-sm text-muted-foreground">Clique em Conectar para vincular sua conta profissional do Instagram.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {accounts.map((acc) => (
            <AccountCard
              key={acc.id}
              account={acc}
              agents={agents}
              onAgentChange={handleAgentChange}
              onDisconnect={handleDisconnect}
            />
          ))}
        </div>
      )}

      <div className="rounded-lg bg-surface-2 border border-border p-4 space-y-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <CheckCircle2 size={14} className="text-success" />
          Integração via API Oficial Meta
        </div>
        <p className="text-xs text-muted-foreground">
          A Luna responde DMs pelo Instagram usando a Instagram Messaging API. Não utiliza automação de navegador ou scraping.
          Requer conta Business ou Creator e aprovação de App Review para acesso em produção.
        </p>
        <a
          href="https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
        >
          Documentação Meta <ExternalLink size={10} />
        </a>
      </div>
    </div>
  );
}
