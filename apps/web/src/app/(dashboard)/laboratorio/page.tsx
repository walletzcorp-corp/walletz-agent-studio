'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../hooks/use-auth';
import { labApi, type ChatMessage, type LabSession } from '../../../lib/lab-api';
import { Button, Card, CardContent, Badge, Skeleton } from '@walletz/ui';
import {
  Bot, Send, User, FlaskConical, RefreshCw, ChevronDown, Info,
  Trash2, History, Wifi, WifiOff,
} from 'lucide-react';
import { api } from '../../../lib/api';
import { withBasePath } from '../../../lib/paths';

interface Agent {
  id: string;
  name: string;
  status: string;
  objective: string | null;
}

interface DisplayMessage extends ChatMessage {
  traceId?: string;
  retrievedChunks?: Array<{ content: string; source: string }>;
  tokens?: { input: number; output: number };
  error?: string;
}

export default function LaboratorioPage() {
  const { tenantId } = useAuth();

  // Agent list
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [loadingAgents, setLoadingAgents] = useState(true);

  // Mode: simulation or real integration
  const [mode, setMode] = useState<'simulation' | 'integration'>('simulation');

  // Active session
  const [currentSession, setCurrentSession] = useState<LabSession | null>(null);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);

  // Saved sessions list
  const [sessions, setSessions] = useState<LabSession[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [loadingSessions, setLoadingSessions] = useState(false);

  // Chat state
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [showSources, setShowSources] = useState<Set<number>>(new Set());
  const bottomRef = useRef<HTMLDivElement>(null);

  // Load agents
  useEffect(() => {
    if (!tenantId) return;
    api
      .get<Agent[]>(`/tenants/${tenantId}/agents`)
      .then(({ data }) => {
        setAgents(data);
        if (data.length > 0) setSelectedAgentId(data[0]!.id);
      })
      .catch(() => {})
      .finally(() => setLoadingAgents(false));
  }, [tenantId]);

  // Auto-scroll
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Load sessions when agent changes
  const loadSessions = useCallback(async (agentId: string) => {
    if (!tenantId || !agentId) return;
    setLoadingSessions(true);
    try {
      const { data } = await labApi.listSessions(tenantId, agentId);
      setSessions(data);
    } catch {
      // non-critical
    } finally {
      setLoadingSessions(false);
    }
  }, [tenantId]);

  useEffect(() => {
    if (selectedAgentId) void loadSessions(selectedAgentId);
  }, [selectedAgentId, loadSessions]);

  const selectedAgent = agents.find((a) => a.id === selectedAgentId);

  // Start a new persistent session
  const startNewSession = async () => {
    if (!tenantId || !selectedAgentId) return;
    setMessages([]);
    setCurrentSession(null);
    try {
      const { data } = await labApi.createSession(tenantId, selectedAgentId, mode);
      setCurrentSession(data);
      await loadSessions(selectedAgentId);
    } catch {
      // proceed in-memory if session creation fails
    }
  };

  // Load an existing session
  const openSession = async (sessionId: string) => {
    if (!tenantId) return;
    try {
      const { data } = await labApi.getSession(tenantId, sessionId);
      setCurrentSession(data);
      setMessages((data.messages ?? []) as DisplayMessage[]);
      setShowHistory(false);
    } catch {
      // ignore
    }
  };

  // Delete a session
  const removeSession = async (sessionId: string) => {
    if (!tenantId) return;
    try {
      await labApi.deleteSession(tenantId, sessionId);
      if (currentSession?.id === sessionId) {
        setCurrentSession(null);
        setMessages([]);
      }
      await loadSessions(selectedAgentId);
    } catch {
      // ignore
    }
  };

  const handleSend = async () => {
    if (!tenantId || !selectedAgentId || !input.trim() || loading) return;

    const userMsg: DisplayMessage = { role: 'user', content: input.trim() };
    const history: ChatMessage[] = messages
      .filter((m) => !m.error)
      .map((m) => ({ role: m.role, content: m.content }));

    // Ensure we have a session before sending
    let sessionId = currentSession?.id;
    if (!sessionId) {
      try {
        const { data } = await labApi.createSession(tenantId, selectedAgentId, mode);
        setCurrentSession(data);
        sessionId = data.id;
        await loadSessions(selectedAgentId);
      } catch {
        // proceed in-memory
      }
    }

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    let assistantMsg: DisplayMessage;

    try {
      const { data } = await labApi.chat(tenantId, selectedAgentId, userMsg.content, history, sessionId);
      assistantMsg = {
        role: 'assistant',
        content: data.reply,
        traceId: data.traceId,
        retrievedChunks: data.retrievedChunks,
        tokens: { input: data.inputTokens, output: data.outputTokens },
      };
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ??
        'Erro ao processar mensagem';
      assistantMsg = { role: 'assistant', content: '', error: msg };
    } finally {
      setLoading(false);
    }

    setMessages((prev) => [...prev, assistantMsg!]);

    // Persist messages in DB
    if (sessionId) {
      const updatedMsgs = [
        ...history,
        { role: userMsg.role, content: userMsg.content },
        {
          role: assistantMsg!.role,
          content: assistantMsg!.content,
          ...(assistantMsg!.traceId !== undefined && { traceId: assistantMsg!.traceId }),
          ...(assistantMsg!.error !== undefined && { error: assistantMsg!.error }),
        },
      ];
      labApi
        .updateSession(tenantId, sessionId, { messages: updatedMsgs })
        .catch(() => {});
    }
  };

  const toggleSources = (idx: number) => {
    setShowSources((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col p-6 gap-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <FlaskConical className="h-6 w-6 text-primary" />
            Laboratório
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Teste seus agentes antes de publicar
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Mode indicator */}
          <button
            onClick={() => setMode((m) => m === 'simulation' ? 'integration' : 'simulation')}
            title="Alternar modo"
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold border transition-colors ${
              mode === 'simulation'
                ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-400 dark:border-amber-800'
                : 'bg-green-50 text-green-700 border-green-200 dark:bg-green-950/30 dark:text-green-400 dark:border-green-800'
            }`}
          >
            {mode === 'simulation' ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3" />}
            {mode === 'simulation' ? 'SIMULAÇÃO' : 'INTEGRAÇÃO REAL'}
          </button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowHistory((v) => !v)}
          >
            <History className="h-3.5 w-3.5 mr-1" />
            Histórico
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => void startNewSession()}
            disabled={!selectedAgentId}
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1" />
            Nova conversa
          </Button>
        </div>
      </div>

      <div className="flex gap-4 flex-1 min-h-0">
        {/* History sidebar */}
        {showHistory && (
          <Card className="w-64 shrink-0 overflow-y-auto">
            <CardContent className="py-3 px-3 space-y-1">
              <p className="text-xs font-semibold text-muted-foreground mb-2">Conversas salvas</p>
              {loadingSessions ? (
                <Skeleton className="h-8 w-full" />
              ) : sessions.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nenhuma conversa salva</p>
              ) : (
                sessions.map((s) => (
                  <div
                    key={s.id}
                    className={`flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-xs cursor-pointer hover:bg-muted transition-colors ${
                      currentSession?.id === s.id ? 'bg-muted font-medium' : ''
                    }`}
                    onClick={() => void openSession(s.id)}
                  >
                    <span className="truncate flex-1">
                      {s.title ?? `Conversa ${new Date(s.createdAt).toLocaleDateString('pt-BR')}`}
                      {s.messageCount !== undefined && (
                        <span className="text-muted-foreground ml-1">({s.messageCount})</span>
                      )}
                    </span>
                    <button
                      onClick={(e) => { e.stopPropagation(); void removeSession(s.id); }}
                      className="shrink-0 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        )}

        <div className="flex flex-col flex-1 gap-4 min-h-0">
          {/* Agent selector */}
          <Card className="shrink-0">
            <CardContent className="py-3 px-4">
              <div className="flex items-center gap-3 flex-wrap">
                <label className="text-sm font-medium text-muted-foreground whitespace-nowrap">
                  Agente:
                </label>
                {loadingAgents ? (
                  <Skeleton className="h-8 w-48" />
                ) : agents.length === 0 ? (
                  <span className="text-sm text-muted-foreground">
                    Nenhum agente criado.{' '}
                    <a href={withBasePath('/agentes/novo')} className="text-primary underline">
                      Criar agente
                    </a>
                  </span>
                ) : (
                  <select
                    className="rounded-md border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                    value={selectedAgentId}
                    onChange={(e) => {
                      setSelectedAgentId(e.target.value);
                      setMessages([]);
                      setCurrentSession(null);
                    }}
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                        {a.status === 'draft' ? ' (rascunho)' : ''}
                      </option>
                    ))}
                  </select>
                )}
                {selectedAgent && (
                  <Badge variant="outline" className="text-xs">
                    {selectedAgent.status}
                  </Badge>
                )}
                {currentSession && (
                  <span className="text-[10px] text-muted-foreground font-mono ml-auto">
                    sessão {currentSession.id.slice(-8)}
                  </span>
                )}
              </div>
              {selectedAgent?.objective && (
                <p className="mt-1.5 text-xs text-muted-foreground flex items-center gap-1">
                  <Info className="h-3 w-3" />
                  {selectedAgent.objective}
                </p>
              )}
            </CardContent>
          </Card>

          {/* Chat area */}
          <div className="flex-1 overflow-y-auto rounded-lg border border-border bg-background p-4 space-y-4 min-h-0">
            {messages.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full gap-3 text-center text-muted-foreground">
                <Bot className="h-12 w-12 opacity-20" />
                <div>
                  <p className="font-medium">Inicie uma conversa</p>
                  <p className="text-xs mt-1">
                    Digite uma pergunta para testar como o agente responde
                  </p>
                  {mode === 'simulation' && (
                    <p className="text-xs mt-1 text-amber-600 dark:text-amber-400">
                      Modo SIMULAÇÃO — integrações externas não são usadas
                    </p>
                  )}
                </div>
              </div>
            )}

            {messages.map((msg, i) => (
              <div key={i} className={`flex gap-3 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                {msg.role === 'assistant' && (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 mt-1">
                    <Bot className="h-3.5 w-3.5 text-primary" />
                  </div>
                )}

                <div className={`max-w-[75%] space-y-1.5 ${msg.role === 'user' ? 'items-end' : 'items-start'} flex flex-col`}>
                  <div
                    className={`rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-primary text-primary-foreground rounded-tr-sm'
                        : msg.error
                        ? 'bg-destructive/10 text-destructive border border-destructive/20 rounded-tl-sm'
                        : 'bg-muted rounded-tl-sm'
                    }`}
                  >
                    {msg.error ? (
                      <span>{msg.error}</span>
                    ) : (
                      <span className="whitespace-pre-line">{msg.content}</span>
                    )}
                  </div>

                  {msg.role === 'assistant' && !msg.error && (
                    <div className="flex items-center gap-2 flex-wrap">
                      {msg.tokens && (
                        <span className="text-[10px] text-muted-foreground">
                          {msg.tokens.input + msg.tokens.output} tokens
                        </span>
                      )}
                      {msg.retrievedChunks && msg.retrievedChunks.length > 0 && (
                        <button
                          onClick={() => toggleSources(i)}
                          className="flex items-center gap-0.5 text-[10px] text-primary hover:underline"
                        >
                          <ChevronDown className={`h-2.5 w-2.5 transition-transform ${showSources.has(i) ? 'rotate-180' : ''}`} />
                          {msg.retrievedChunks.length} fonte(s)
                        </button>
                      )}
                      {msg.traceId && (
                        <span className="text-[10px] text-muted-foreground font-mono">
                          {msg.traceId.slice(-8)}
                        </span>
                      )}
                    </div>
                  )}

                  {showSources.has(i) && msg.retrievedChunks && msg.retrievedChunks.length > 0 && (
                    <div className="rounded-lg border border-border bg-muted/50 p-3 space-y-2 text-xs max-w-full">
                      {msg.retrievedChunks.map((chunk, j) => (
                        <div key={j}>
                          <p className="font-medium text-muted-foreground mb-1">📄 {chunk.source}</p>
                          <p className="text-foreground/80 line-clamp-3">{chunk.content}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {msg.role === 'user' && (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary mt-1">
                    <User className="h-3.5 w-3.5 text-primary-foreground" />
                  </div>
                )}
              </div>
            ))}

            {loading && (
              <div className="flex gap-3 justify-start">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 mt-1">
                  <Bot className="h-3.5 w-3.5 text-primary" />
                </div>
                <div className="rounded-2xl rounded-tl-sm bg-muted px-4 py-3">
                  <div className="flex gap-1">
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50 animate-bounce"
                        style={{ animationDelay: `${i * 0.15}s` }}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          {/* Input area */}
          <div className="shrink-0 flex gap-2">
            <textarea
              className="flex-1 resize-none rounded-xl border border-input bg-background px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring min-h-[52px] max-h-32"
              placeholder={selectedAgentId ? 'Digite sua mensagem…' : 'Selecione um agente'}
              value={input}
              disabled={!selectedAgentId || loading}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              rows={1}
            />
            <Button
              onClick={() => void handleSend()}
              disabled={!input.trim() || !selectedAgentId || loading}
              className="self-end h-[52px] w-[52px] rounded-xl p-0"
            >
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
