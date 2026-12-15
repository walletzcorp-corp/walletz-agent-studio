'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Instagram, Loader2, AlertTriangle, CheckCircle2, Bot } from 'lucide-react';
import { useAuth } from '../../../../../hooks/use-auth';
import { agentsApi, type Agent } from '../../../../../lib/agents-api';
import { metaSocialApi, type OAuthPage } from '../../../../../lib/meta-social-api';
import { apiErrorMessage } from '../../../../../lib/studio-api';
import { BASE_PATH } from '../../../../../lib/paths';

const META_PERMISSIONS = [
  'instagram_basic',
  'instagram_manage_messages',
  'pages_show_list',
  'pages_read_engagement',
  'pages_messaging',
].join(',');

function callbackRedirectUri(): string {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}${BASE_PATH}/canais/instagram/callback`;
}

export default function InstagramCallbackPage() {
  const router = useRouter();
  const { tenantId: rawTenantId, isLoading: authLoading } = useAuth();
  const tenantId = rawTenantId ?? '';

  const [step, setStep] = useState<'loading' | 'pick_page' | 'connecting' | 'success' | 'error'>('loading');
  const [pages, setPages] = useState<OAuthPage[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const exchangeCode = useCallback(async (code: string) => {
    try {
      const res = await metaSocialApi.oauthCallback(code, callbackRedirectUri());
      const igPages = res.data.pages.filter((p) => p.instagramAccountId);
      if (igPages.length === 0) {
        setStep('error');
        setError('Nenhuma conta profissional do Instagram foi encontrada nas suas Páginas do Facebook. Certifique-se de usar uma conta Business ou Creator e que ela esteja vinculada a uma Página que você administra.');
        return;
      }
      setPages(igPages);
      setStep('pick_page');
    } catch (e) {
      setStep('error');
      setError(apiErrorMessage(e));
    }
  }, []);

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
      router.replace(`${BASE_PATH}/canais/instagram`);
      return;
    }

    void exchangeCode(code);
  }, [authLoading, exchangeCode, router]);

  useEffect(() => {
    if (!tenantId) return;
    agentsApi.list(tenantId).then((res) => {
      setAgents(res.data);
      const firstPublished = res.data.find((a) => a.status === 'published');
      if (firstPublished) setAgentId(firstPublished.id);
    }).catch(() => { /* agents are optional */ });
  }, [tenantId]);

  const handleConnect = async (page: OAuthPage) => {
    if (!tenantId) {
      setStep('error');
      setError('Sessão expirada. Por favor, faça login novamente.');
      return;
    }
    setStep('connecting');
    try {
      await metaSocialApi.connectInstagram(tenantId, {
        accountId: page.instagramAccountId!,
        accountName: page.name,
        username: page.instagramUsername,
        accessToken: page.accessToken,
        agentId: agentId || undefined,
        permissions: META_PERMISSIONS.split(','),
      });
      setStep('success');
      setTimeout(() => router.replace(`${BASE_PATH}/canais/instagram`), 2000);
    } catch (e) {
      setStep('error');
      setError(apiErrorMessage(e));
    }
  };

  if (step === 'loading') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-pink-500 to-purple-600 text-white">
          <Instagram size={28} />
        </span>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 size={18} className="animate-spin" />
          <span className="text-sm">Conectando com o Instagram...</span>
        </div>
      </div>
    );
  }

  if (step === 'connecting') {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-pink-500 to-purple-600 text-white">
          <Instagram size={28} />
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
        <p className="font-semibold text-foreground">Instagram conectado com sucesso!</p>
        <p className="text-sm text-muted-foreground">Redirecionando...</p>
      </div>
    );
  }

  if (step === 'error') {
    return (
      <div className="mx-auto max-w-lg px-4 py-10 space-y-6">
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-pink-500 to-purple-600 text-white">
            <Instagram size={28} />
          </span>
          <div className="rounded-lg bg-danger/10 border border-danger/20 px-5 py-4 flex gap-3 text-left">
            <AlertTriangle size={18} className="text-danger shrink-0 mt-0.5" />
            <p className="text-sm text-danger">{error}</p>
          </div>
          <button
            onClick={() => router.replace(`${BASE_PATH}/canais/instagram`)}
            className="rounded-lg border border-border px-5 py-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            Voltar
          </button>
        </div>
      </div>
    );
  }

  // step === 'pick_page'
  const publishedAgents = agents.filter((a) => a.status === 'published');

  return (
    <div className="mx-auto max-w-lg px-4 py-10 space-y-6">
      <div className="flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-pink-500 to-purple-600 text-white">
          <Instagram size={20} />
        </span>
        <div>
          <h1 className="text-xl font-bold">Escolha a conta do Instagram</h1>
          <p className="text-sm text-muted-foreground">Selecione a conta profissional que a Luna vai gerenciar.</p>
        </div>
      </div>

      {publishedAgents.length > 0 && (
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
            {publishedAgents.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
      )}

      <div className="space-y-3">
        {pages.map((page) => (
          <button
            key={page.id}
            onClick={() => handleConnect(page)}
            className="w-full flex items-center gap-4 rounded-xl border border-border bg-surface-1 px-5 py-4 hover:border-primary/50 hover:bg-surface-2 transition-all text-left"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-pink-500 to-purple-600 text-white">
              <Instagram size={18} />
            </span>
            <div>
              <p className="font-semibold text-foreground">
                {page.instagramUsername ? `@${page.instagramUsername}` : page.name}
              </p>
              <p className="text-xs text-muted-foreground">Vinculado à Página: {page.name}</p>
            </div>
          </button>
        ))}
      </div>

      <button
        onClick={() => router.replace(`${BASE_PATH}/canais/instagram`)}
        className="w-full text-center text-sm text-muted-foreground hover:text-foreground transition-colors py-2"
      >
        Cancelar
      </button>
    </div>
  );
}
