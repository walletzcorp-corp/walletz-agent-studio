'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Linkedin, Loader2, AlertTriangle, CheckCircle2, Bot, Building2, User } from 'lucide-react';
import { useAuth } from '../../../../../hooks/use-auth';
import { agentsApi, type Agent } from '../../../../../lib/agents-api';
import { linkedinApi, type LinkedinOAuthResult } from '../../../../../lib/linkedin-api';
import { apiErrorMessage } from '../../../../../lib/studio-api';
import { BASE_PATH } from '../../../../../lib/paths';

function callbackRedirectUri(): string {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}${BASE_PATH}/canais/linkedin/callback`;
}

export default function LinkedinCallbackPage() {
  const router = useRouter();
  const { tenantId: rawTenantId, isLoading: authLoading } = useAuth();
  const tenantId = rawTenantId ?? '';

  const [step, setStep] = useState<'loading' | 'pick_account' | 'connecting' | 'success' | 'error'>('loading');
  const [oauthResult, setOauthResult] = useState<LinkedinOAuthResult | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const exchangeCode = useCallback(async (code: string, appType: string) => {
    try {
      const res = await linkedinApi.oauthCallback(code, callbackRedirectUri(), appType);
      if (appType === 'org' && res.data.organizations.length > 0) {
        // Auto-connect the org without showing selection screen
        setOauthResult(res.data);
        setStep('connecting');
        const org = res.data.organizations[0]!;
        await linkedinApi.connectAccount(tenantId, {
          accountType: 'organization',
          accountId: org.id,
          accountName: org.name ?? 'Walletz Corp',
          accessToken: org.accessToken,
          ...(org.vanityName !== undefined && { vanityName: org.vanityName }),
          ...(org.refreshToken !== undefined && { refreshToken: org.refreshToken }),
          ...(org.expiresAt !== undefined && { expiresAt: org.expiresAt }),
          ...(org.refreshExpiresAt !== undefined && { refreshExpiresAt: org.refreshExpiresAt }),
        });
        setStep('success');
        setTimeout(() => router.replace(`${BASE_PATH}/canais/linkedin`), 2000);
      } else {
        setOauthResult(res.data);
        setStep('pick_account');
      }
    } catch (e) {
      setStep('error');
      setError(apiErrorMessage(e));
    }
  }, [tenantId, router]);

  useEffect(() => {
    if (authLoading) return;

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const oauthError = params.get('error');
    const errorDescription = params.get('error_description');

    // Clean up URL
    const url = new URL(window.location.href);
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    url.searchParams.delete('error');
    url.searchParams.delete('error_description');
    window.history.replaceState({}, '', url.toString());

    if (oauthError) {
      setStep('error');
      setError(errorDescription ?? 'Autorização cancelada. Tente novamente.');
      return;
    }

    if (!code) {
      router.replace(`${BASE_PATH}/canais/linkedin`);
      return;
    }

    // Decode app_type from state (encoded as btoa JSON {nonce, type})
    let appType = 'personal';
    const rawState = params.get('state');
    if (rawState) {
      try { appType = (JSON.parse(atob(rawState)) as { type?: string }).type ?? 'personal'; } catch { /* legacy plain state */ }
    }

    void exchangeCode(code, appType);
  }, [authLoading, exchangeCode, router]);

  useEffect(() => {
    if (!tenantId) return;
    agentsApi.list(tenantId).then((res) => {
      setAgents(res.data);
      const firstPublished = res.data.find((a) => a.status === 'published');
      if (firstPublished) setAgentId(firstPublished.id);
    }).catch(() => { /* agents are optional */ });
  }, [tenantId]);

  const handleConnectMember = async () => {
    if (!tenantId || !oauthResult) return;
    setStep('connecting');
    try {
      const m = oauthResult.member;
      await linkedinApi.connectAccount(tenantId, {
        accountType: 'member',
        accountId: m.id,
        accountName: m.name,
        permissions: m.permissions,
        accessToken: m.accessToken,
        ...(m.vanityName !== undefined && { vanityName: m.vanityName }),
        ...(m.refreshToken !== undefined && { refreshToken: m.refreshToken }),
        ...(m.expiresAt !== undefined && { expiresAt: m.expiresAt }),
        ...(m.refreshExpiresAt !== undefined && { refreshExpiresAt: m.refreshExpiresAt }),
        ...(agentId && { agentId }),
      });
      setStep('success');
      setTimeout(() => router.replace(`${BASE_PATH}/canais/linkedin`), 2000);
    } catch (e) {
      setStep('error');
      setError(apiErrorMessage(e));
    }
  };

  const handleConnectOrg = async (org: LinkedinOAuthResult['organizations'][number]) => {
    if (!tenantId) return;
    setStep('connecting');
    try {
      await linkedinApi.connectAccount(tenantId, {
        accountType: 'organization',
        accountId: org.id,
        accountName: org.name,
        accessToken: org.accessToken,
        ...(org.vanityName !== undefined && { vanityName: org.vanityName }),
        ...(org.refreshToken !== undefined && { refreshToken: org.refreshToken }),
        ...(org.expiresAt !== undefined && { expiresAt: org.expiresAt }),
        ...(org.refreshExpiresAt !== undefined && { refreshExpiresAt: org.refreshExpiresAt }),
        ...(agentId && { agentId }),
      });
      setStep('success');
      setTimeout(() => router.replace(`${BASE_PATH}/canais/linkedin`), 2000);
    } catch (e) {
      setStep('error');
      setError(apiErrorMessage(e));
    }
  };

  if (step === 'loading') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-[#0A66C2] text-white">
          <Linkedin size={28} />
        </span>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 size={18} className="animate-spin" />
          <span className="text-sm">Conectando com o LinkedIn...</span>
        </div>
      </div>
    );
  }

  if (step === 'connecting') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-[#0A66C2] text-white">
          <Linkedin size={28} />
        </span>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 size={18} className="animate-spin" />
          <span className="text-sm">Salvando conexão...</span>
        </div>
      </div>
    );
  }

  if (step === 'success') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <CheckCircle2 size={48} className="text-success" />
        <p className="font-semibold text-foreground">LinkedIn conectado com sucesso!</p>
        <p className="text-sm text-muted-foreground">Redirecionando...</p>
      </div>
    );
  }

  if (step === 'error') {
    return (
      <div className="mx-auto max-w-lg px-4 py-10 space-y-6">
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-[#0A66C2] text-white">
            <Linkedin size={28} />
          </span>
          <div className="rounded-lg bg-danger/10 border border-danger/20 px-5 py-4 flex gap-3 text-left">
            <AlertTriangle size={18} className="text-danger shrink-0 mt-0.5" />
            <p className="text-sm text-danger">{error}</p>
          </div>
          <button
            onClick={() => router.replace(`${BASE_PATH}/canais/linkedin`)}
            className="rounded-lg border border-border px-5 py-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            Voltar
          </button>
        </div>
      </div>
    );
  }

  // step === 'pick_account'
  const publishedAgents = agents.filter((a) => a.status === 'published');

  return (
    <div className="mx-auto max-w-lg px-4 py-10 space-y-6">
      <div className="flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-xl bg-[#0A66C2] text-white">
          <Linkedin size={20} />
        </span>
        <div>
          <h1 className="text-xl font-bold">Escolha a conta LinkedIn</h1>
          <p className="text-sm text-muted-foreground">
            Selecione o perfil ou página que deseja conectar ao Walletz.
          </p>
        </div>
      </div>

      {publishedAgents.length > 0 && (
        <div>
          <label className="block text-xs font-medium text-muted-foreground mb-1.5">
            <Bot size={12} className="inline mr-1" />
            Agente associado
          </label>
          <select
            className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
          >
            <option value="">— Primeiro agente publicado —</option>
            {publishedAgents.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
      )}

      <div className="space-y-3">
        {/* Member profile */}
        {oauthResult && (
          <button
            onClick={handleConnectMember}
            className="w-full flex items-center gap-4 rounded-xl border border-border bg-surface-1 px-5 py-4 hover:border-[#0A66C2]/50 hover:bg-surface-2 transition-all text-left"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#0A66C2] text-white">
              <User size={18} />
            </span>
            <div>
              <p className="font-semibold text-foreground">{oauthResult.member.name}</p>
              <p className="text-xs text-muted-foreground">
                Perfil Pessoal
                {oauthResult.member.vanityName && ` · @${oauthResult.member.vanityName}`}
              </p>
            </div>
          </button>
        )}

        {/* Organization pages */}
        {oauthResult?.organizations.map((org) => (
          <button
            key={org.id}
            onClick={() => handleConnectOrg(org)}
            className="w-full flex items-center gap-4 rounded-xl border border-border bg-surface-1 px-5 py-4 hover:border-[#0A66C2]/50 hover:bg-surface-2 transition-all text-left"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#0A66C2]/10 text-[#0A66C2]">
              <Building2 size={18} />
            </span>
            <div>
              <p className="font-semibold text-foreground">{org.name}</p>
              <p className="text-xs text-muted-foreground">
                Página de Empresa
                {org.vanityName && ` · @${org.vanityName}`}
              </p>
            </div>
          </button>
        ))}
      </div>

      <button
        onClick={() => router.replace(`${BASE_PATH}/canais/linkedin`)}
        className="w-full text-center text-sm text-muted-foreground hover:text-foreground transition-colors py-2"
      >
        Cancelar
      </button>
    </div>
  );
}
