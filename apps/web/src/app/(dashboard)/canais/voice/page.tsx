'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Loader2, Phone, PlugZap, RefreshCw, Trash2 } from 'lucide-react';
import { useAuth } from '../../../../hooks/use-auth';
import { apiErrorMessage, plansApi } from '../../../../lib/studio-api';
import { VOICE_STATUS_LABELS, voiceApi, type VoiceConnection } from '../../../../lib/voice-api';
import { useConfirm } from '../../../../components/confirm-dialog';

export default function VoicePage() {
  const { tenantId } = useAuth();
  const confirm = useConfirm();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [connection, setConnection] = useState<VoiceConnection | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [rotating, setRotating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!tenantId) return;
    try {
      const plan = await plansApi.summary(tenantId);
      setEnabled(plan.data.enabledFeatures.voice);
      const res = await voiceApi.getConnection(tenantId).catch((err: unknown) => {
        // Sem o recurso no plano, a consulta continua permitida; outro erro precisa aparecer.
        if (plan.data.enabledFeatures.voice) throw err;
        return { data: { connection: null } };
      });
      setConnection(res.data.connection);
    } catch (err) {
      setError(apiErrorMessage(err, 'Não foi possível carregar o Voice AI.'));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
      return true;
    } catch (err) {
      setError(apiErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    if (!tenantId) return;
    if (await act(() => voiceApi.connect(tenantId, apiKey.trim()))) {
      setApiKey('');
      setRotating(false);
    }
  };

  const disconnect = async () => {
    if (!tenantId) return;
    const ok = await confirm({
      title: 'Desconectar a Vapi?',
      description: 'A chave é removida do Agent Studio. Os demais canais não são afetados.',
      action: 'Desconectar',
    });
    if (ok) await act(() => voiceApi.disconnect(tenantId));
  };

  const showForm = enabled && (!connection || rotating);

  return (
    <div className="page-container space-y-6">
      <div>
        <h1 className="text-2xl font-display font-semibold text-foreground">Voice AI</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">Atendimento telefônico inteligente para seus agentes.</p>
      </div>

      {error && <div role="alert" className="rounded-lg border border-neural-danger/40 bg-neural-danger/5 p-3 text-sm text-neural-danger">{error}</div>}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div>
      ) : (
        <>
          {enabled === false && (
            <div className="neural-card p-8 text-center space-y-2">
              <Phone className="h-7 w-7 text-primary mx-auto" />
              <p className="text-sm font-semibold text-foreground">Voice AI não está liberado para esta organização</p>
              <p className="text-xs text-muted-foreground">É um módulo contratado à parte. Fale com a Walletz para ativar.</p>
              <Link href="/billing" className="text-xs text-neural-blue hover:underline">Ver plano</Link>
            </div>
          )}

          {connection && (
            <div className="neural-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-foreground">Vapi</p>
                  <p className="text-xs text-muted-foreground font-mono">Chave {connection.keyMask}</p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${connection.status === 'connected' ? 'badge-success' : 'badge-danger'}`}>
                  {VOICE_STATUS_LABELS[connection.status]}
                </span>
              </div>
              {connection.lastError && (
                <p className="text-xs text-neural-warning inline-flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {connection.lastError}</p>
              )}
              {connection.lastValidatedAt && (
                <p className="text-[11px] text-muted-foreground">Última validação: {new Date(connection.lastValidatedAt).toLocaleString('pt-BR')}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {enabled && (
                  <>
                    <button disabled={busy} onClick={() => void act(() => voiceApi.test(tenantId!))} className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border inline-flex items-center gap-1.5">
                      <RefreshCw className="h-3.5 w-3.5" /> Testar conexão
                    </button>
                    <button disabled={busy} onClick={() => setRotating((v) => !v)} className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border">
                      Atualizar credencial
                    </button>
                  </>
                )}
                <button disabled={busy} onClick={() => void disconnect()} className="btn-ghost rounded-lg px-3 py-2 text-xs border border-border inline-flex items-center gap-1.5 text-neural-danger">
                  <Trash2 className="h-3.5 w-3.5" /> Desconectar
                </button>
              </div>
            </div>
          )}

          {showForm && (
            <form className="neural-card p-5 space-y-3" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
              <h2 className="text-sm font-semibold text-foreground">{connection ? 'Atualizar chave da Vapi' : 'Conectar telefonia'}</h2>
              <div className="space-y-1">
                <label htmlFor="vapi-key" className="text-xs font-medium text-muted-foreground">Chave privada (Private Key) da sua conta Vapi</label>
                <input
                  id="vapi-key"
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface-1 px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
                />
                <p className="text-[11px] text-muted-foreground">A chave é validada na Vapi, guardada criptografada e nunca exibida de novo. O consumo é cobrado pela Vapi na sua conta.</p>
              </div>
              <button type="submit" disabled={busy || apiKey.trim().length < 16} className="btn-primary rounded-lg px-4 py-2 text-sm inline-flex items-center gap-2">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />} Validar e conectar
              </button>
            </form>
          )}

          {enabled && (
            <p className="text-xs text-muted-foreground">
              Etapa atual: conexão da conta de telefonia. Vínculo de números, atendimento por agentes e histórico de chamadas ainda não estão disponíveis.
            </p>
          )}
        </>
      )}
    </div>
  );
}
