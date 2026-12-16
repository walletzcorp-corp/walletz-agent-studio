'use client';

import { useCallback, useEffect, useState } from 'react';
import { Linkedin, Plus, Trash2, Bot, AlertTriangle, ExternalLink, CheckCircle2, Loader2, Building2, User } from 'lucide-react';
import { useAuth } from '../../../../hooks/use-auth';
import { agentsApi, type Agent } from '../../../../lib/agents-api';
import { linkedinApi, type LinkedinAccount } from '../../../../lib/linkedin-api';
import { apiErrorMessage } from '../../../../lib/studio-api';
import { useConfirm } from '../../../../components/confirm-dialog';
import { BASE_PATH } from '../../../../lib/paths';

const STATUS: Record<LinkedinAccount['status'], { label: string; className: string }> = {
  connected: { label: 'Conectado', className: 'badge-success' },
  pending: { label: 'Pendente', className: 'badge-warning' },
  disconnected: { label: 'Desconectado', className: 'bg-surface-2 text-muted-foreground border border-border' },
  error: { label: 'Erro', className: 'badge-danger' },
  token_expired: { label: 'Token expirado', className: 'badge-danger' },
};

const LINKEDIN_SCOPES = 'openid profile email w_member_social';
const LINKEDIN_ORG_SCOPES = 'w_organization_social';

function buildOAuthUrl(clientId: string, redirectUri: string, appType: 'personal' | 'org' = 'personal'): string {
  const scope = appType === 'org' ? LINKEDIN_ORG_SCOPES : LINKEDIN_SCOPES;
  const state = btoa(JSON.stringify({ nonce: crypto.randomUUID(), type: appType }));
  const params = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope, state });
  return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
}

function AccountCard({
  account,
  agents,
  onAgentChange,
  onDisconnect,
}: {
  account: LinkedinAccount;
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
    const label = account.vanityName ?? account.accountName ?? account.accountId;
    const ok = await confirm({
      title: `Desconectar ${account.accountType === 'organization' ? 'Página' : 'Perfil'} LinkedIn`,
      description: `Remover "${label}"? O agente deixará de poder publicar no LinkedIn por esta conta.`,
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
  const isOrg = account.accountType === 'organization';

  return (
    <div className="rounded-xl border border-border bg-surface-1 p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#0A66C2] text-white">
            {isOrg ? <Building2 size={18} /> : <Linkedin size={18} />}
          </span>
          <div>
            <p className="font-semibold text-foreground">
              {account.accountName ?? account.accountId}
            </p>
            <p className="text-xs text-muted-foreground">
              {isOrg ? 'Página da Empresa' : 'Perfil Pessoal'} · LinkedIn
              {account.vanityName && ` · @${account.vanityName}`}
            </p>
          </div>
        </div>
        <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${s.className}`}>
          {s.label}
        </span>
      </div>

      <div>
        <label className="block text-xs font-medium text-muted-foreground mb-1.5">
          <Bot size={12} className="inline mr-1" />
          Agente associado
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

      {account.expiresAt && (
        <p className="text-xs text-muted-foreground">
          Token expira: {new Date(account.expiresAt).toLocaleDateString('pt-BR')}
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

function ConnectForm({ onCancel }: { onCancel: () => void }) {
  const clientId = process.env.NEXT_PUBLIC_LINKEDIN_CLIENT_ID ?? '';
  const orgClientId = process.env.NEXT_PUBLIC_LINKEDIN_ORG_CLIENT_ID ?? '';

  const redirectUri =
    typeof window !== 'undefined'
      ? `${window.location.origin}${BASE_PATH}/canais/linkedin/callback`
      : '';

  if (!clientId || clientId === 'placeholder') {
    return (
      <div className="rounded-xl border border-warning/40 bg-warning/5 p-6 space-y-3">
        <div className="flex items-center gap-2">
          <AlertTriangle size={18} className="text-warning" />
          <p className="text-sm font-medium text-foreground">Integração com LinkedIn indisponível</p>
        </div>
        <p className="text-sm text-muted-foreground">
          A integração com LinkedIn não está ativa neste ambiente. Entre em contato com o suporte da Walletz para configurá-la.
        </p>
        <button onClick={onCancel} className="text-sm text-muted-foreground hover:text-foreground transition-colors">
          Fechar
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-surface-1 p-6 space-y-5">
      <div>
        <h3 className="font-semibold mb-1">Conectar LinkedIn</h3>
        <p className="text-sm text-muted-foreground">
          Escolha o tipo de conta que deseja conectar ao Walletz Agent Studio.
        </p>
      </div>

      <div className="space-y-3">
        {/* Personal account */}
        <a
          href={buildOAuthUrl(clientId, redirectUri, 'personal')}
          className="w-full flex items-center gap-4 rounded-xl border border-border bg-surface-1 px-5 py-4 hover:border-[#0A66C2]/50 hover:bg-surface-2 transition-all"
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#0A66C2] text-white">
            <User size={18} />
          </span>
          <div className="flex-1 text-left">
            <p className="font-semibold text-foreground text-sm">Perfil Pessoal</p>
            <p className="text-xs text-muted-foreground">Publique como pessoa no LinkedIn</p>
          </div>
          <ExternalLink size={14} className="text-muted-foreground shrink-0" />
        </a>

        {/* Organization page */}
        {orgClientId && orgClientId !== 'placeholder' ? (
          <a
            href={buildOAuthUrl(orgClientId, redirectUri, 'org')}
            className="w-full flex items-center gap-4 rounded-xl border border-[#0A66C2]/30 bg-[#0A66C2]/5 px-5 py-4 hover:border-[#0A66C2]/60 hover:bg-[#0A66C2]/10 transition-all"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#0A66C2]/20 text-[#0A66C2]">
              <Building2 size={18} />
            </span>
            <div className="flex-1 text-left">
              <p className="font-semibold text-foreground text-sm">Walletz Corp (Página de Empresa)</p>
              <p className="text-xs text-muted-foreground">Publique como a empresa no LinkedIn</p>
            </div>
            <ExternalLink size={14} className="text-muted-foreground shrink-0" />
          </a>
        ) : (
          <div className="w-full flex items-center gap-4 rounded-xl border border-border bg-surface-1 px-5 py-4 opacity-50 cursor-not-allowed">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted-foreground">
              <Building2 size={18} />
            </span>
            <div className="flex-1 text-left">
              <p className="font-semibold text-foreground text-sm">Walletz Corp (Página de Empresa)</p>
              <p className="text-xs text-muted-foreground">Aguardando aprovação do Community Management API</p>
            </div>
          </div>
        )}
      </div>

      <button
        onClick={onCancel}
        className="w-full text-center text-sm text-muted-foreground hover:text-foreground transition-colors py-2"
      >
        Cancelar
      </button>

      <p className="text-xs text-muted-foreground">
        Tokens são armazenados com criptografia AES-256 e nunca expostos.
      </p>
    </div>
  );
}

export default function LinkedinPage() {
  const { tenantId: rawTenantId } = useAuth();
  const tenantId = rawTenantId ?? '';
  const [accounts, setAccounts] = useState<LinkedinAccount[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const [acc, ag] = await Promise.all([
        linkedinApi.listAccounts(tenantId),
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
    await linkedinApi.setAgent(tenantId, accountId, agentId);
    await load();
  };

  const handleDisconnect = async (accountId: string) => {
    await linkedinApi.disconnectAccount(tenantId, accountId);
    await load();
  };

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-[#0A66C2] text-white">
            <Linkedin size={20} />
          </span>
          <div>
            <h1 className="text-xl font-bold">LinkedIn</h1>
            <p className="text-sm text-muted-foreground">
              Publique conteúdo e capture leads B2B via LinkedIn.
            </p>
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

      {connecting && <ConnectForm onCancel={() => setConnecting(false)} />}

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={24} className="animate-spin text-muted-foreground" />
        </div>
      ) : accounts.length === 0 && !connecting ? (
        <div className="rounded-xl border border-dashed border-border bg-surface-1 p-10 text-center space-y-3">
          <Linkedin size={32} className="mx-auto text-muted-foreground/40" />
          <p className="font-medium">Nenhuma conta conectada</p>
          <p className="text-sm text-muted-foreground">
            Clique em Conectar para vincular seu perfil ou uma Página de Empresa do LinkedIn.
          </p>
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
          Integração via LinkedIn API Oficial
        </div>
        <p className="text-xs text-muted-foreground">
          Publicação via LinkedIn UGC Posts API. Lead Gen Forms requer aprovação do LinkedIn Marketing Developer Platform (MDP).
          Sem uso de automação de navegador ou scraping.
        </p>
        <a
          href="https://learn.microsoft.com/en-us/linkedin/marketing/integrations/community-management/shares/ugc-post-api"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
        >
          Documentação LinkedIn API <ExternalLink size={10} />
        </a>
      </div>
    </div>
  );
}
