'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Bot, Plus, Search, ChevronRight, Star, Shield, Calendar,
  ShoppingBag, Heart, Car, Utensils, GraduationCap, Hotel, Settings2,
} from 'lucide-react';
import { useAuth } from '../../../../hooks/use-auth';
import { agentsApi, type VerticalTemplate, type VerticalTemplateCategory } from '../../../../lib/agents-api';

// ─── Onboarding Modal ─────────────────────────────────────────────────────────

function OnboardingModal({
  template,
  tenantId,
  onClose,
  onCreated,
}: {
  template: VerticalTemplate;
  tenantId: string;
  onClose: () => void;
  onCreated: (agentId: string) => void;
}) {
  const [step, setStep] = useState<'name' | 'questions' | 'creating'>('name');
  const [agentName, setAgentName] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const questions = template.onboardingQuestions ?? [];
  const requiredQuestions = questions.filter((q) => q.required);
  const allRequiredFilled = requiredQuestions.every((q) => (answers[q.field] ?? '').trim().length > 0);

  async function handleCreate() {
    setStep('creating');
    setError(null);
    try {
      // Build system instructions from answers
      let instructions = template.defaultSystemInstructions ?? '';
      for (const [field, value] of Object.entries(answers)) {
        instructions = instructions.replace(new RegExp(`\\{${field}\\}`, 'g'), value);
      }

      const { data } = await agentsApi.create(tenantId, {
        name: agentName || template.name,
        title: (template.defaultPersonality as Record<string, string>)['name'] ?? template.name,
        objective: instructions,
        persona: template.defaultPersonality as Record<string, unknown>,
        tone: (template.defaultPersonality as Record<string, string>)['tone'] ?? 'professional',
        verticalTemplateSlug: template.slug,
        verticalTemplateVersion: template.version,
      } as never);

      onCreated(data.id);
    } catch (err: unknown) {
      setStep('questions');
      setError(err instanceof Error ? err.message : 'Erro ao criar agente');
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-border bg-surface-1 shadow-2xl">
        {/* Header */}
        <div className="flex items-center gap-3 border-b border-border p-5">
          <span className="text-2xl">{template.icon}</span>
          <div className="flex-1">
            <p className="text-xs text-muted-foreground">Criando agente a partir do template</p>
            <h2 className="font-display font-semibold text-foreground">{template.name}</h2>
          </div>
          <button onClick={onClose} className="rounded-lg p-1 hover:bg-surface-2 text-muted-foreground">✕</button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[60vh] overflow-y-auto">
          {step === 'creating' ? (
            <div className="flex flex-col items-center gap-3 py-8">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              <p className="text-sm text-muted-foreground">Criando seu agente…</p>
            </div>
          ) : (
            <>
              {error && <p className="rounded-lg bg-neural-danger/10 p-3 text-sm text-neural-danger">{error}</p>}

              {/* Agent name */}
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-foreground">Nome do agente <span className="text-neural-danger">*</span></label>
                <input
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  placeholder={template.name}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm focus:border-primary/50 focus:outline-none"
                />
              </div>

              {/* Onboarding questions */}
              {questions.map((q) => (
                <div key={q.id} className="space-y-1.5">
                  <label className="text-sm font-medium text-foreground">
                    {q.label}
                    {q.required && <span className="text-neural-danger ml-0.5">*</span>}
                  </label>
                  {q.type === 'textarea' ? (
                    <textarea
                      rows={3}
                      value={answers[q.field] ?? ''}
                      onChange={(e) => setAnswers({ ...answers, [q.field]: e.target.value })}
                      placeholder={q.placeholder}
                      className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm resize-none focus:border-primary/50 focus:outline-none"
                    />
                  ) : q.type === 'boolean' ? (
                    <div className="flex gap-3">
                      {['Sim', 'Não'].map((opt) => (
                        <button
                          key={opt}
                          onClick={() => setAnswers({ ...answers, [q.field]: opt })}
                          className={`rounded-lg px-4 py-1.5 text-sm border transition-colors ${
                            answers[q.field] === opt
                              ? 'border-primary bg-primary/10 text-primary font-medium'
                              : 'border-border bg-surface-2 text-muted-foreground hover:border-primary/50'
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <input
                      value={answers[q.field] ?? ''}
                      onChange={(e) => setAnswers({ ...answers, [q.field]: e.target.value })}
                      placeholder={q.placeholder}
                      className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm focus:border-primary/50 focus:outline-none"
                    />
                  )}
                </div>
              ))}
            </>
          )}
        </div>

        {/* Footer */}
        {step !== 'creating' && (
          <div className="flex items-center justify-between gap-3 border-t border-border p-4">
            <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-muted-foreground hover:text-foreground">
              Cancelar
            </button>
            <button
              onClick={handleCreate}
              disabled={!agentName.trim() || !allRequiredFilled}
              className="btn-primary rounded-lg px-5 py-2 text-sm disabled:opacity-50"
            >
              Criar agente
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Template Card ────────────────────────────────────────────────────────────

function TemplateCard({
  tpl,
  onSelect,
}: {
  tpl: VerticalTemplate;
  onSelect: (tpl: VerticalTemplate) => void;
}) {
  return (
    <div className="neural-card flex flex-col gap-3 p-5 hover:border-primary/40 transition-colors">
      <div className="flex items-start justify-between">
        <span className="text-3xl">{tpl.icon}</span>
        {tpl.complianceRules.length > 0 && (
          <span title="Regras de compliance incluídas" className="text-muted-foreground">
            <Shield className="h-4 w-4" />
          </span>
        )}
      </div>
      <div className="flex-1">
        <h3 className="font-semibold text-foreground text-sm leading-snug">{tpl.name}</h3>
        <p className="mt-1 text-xs text-muted-foreground leading-relaxed line-clamp-2">{tpl.description}</p>
      </div>
      {tpl.guardrails.length > 0 && (
        <p className="text-xs text-muted-foreground">
          <span className="text-neural-success font-medium">{tpl.guardrails.length}</span> guardrails
          {tpl.onboardingQuestions.length > 0 && (
            <> · <span className="text-primary font-medium">{tpl.onboardingQuestions.length}</span> perguntas de config</>
          )}
        </p>
      )}
      <button
        onClick={() => onSelect(tpl)}
        className="btn-primary mt-auto w-full rounded-lg py-2 text-sm flex items-center justify-center gap-2"
      >
        <Plus className="h-4 w-4" /> Criar agente
      </button>
    </div>
  );
}

// ─── Category icons ───────────────────────────────────────────────────────────

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  food: <Utensils className="h-4 w-4" />,
  saude: <Heart className="h-4 w-4" />,
  agenda: <Calendar className="h-4 w-4" />,
  vendas: <Star className="h-4 w-4" />,
  servicos: <Settings2 className="h-4 w-4" />,
  varejo: <ShoppingBag className="h-4 w-4" />,
  educacao: <GraduationCap className="h-4 w-4" />,
  hospitalidade: <Hotel className="h-4 w-4" />,
  personalizado: <Bot className="h-4 w-4" />,
};

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function MarketplacePage() {
  const { tenantId } = useAuth();
  const router = useRouter();

  const [templates, setTemplates] = useState<VerticalTemplate[]>([]);
  const [categories, setCategories] = useState<VerticalTemplateCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [selectedTpl, setSelectedTpl] = useState<VerticalTemplate | null>(null);

  const load = useCallback(async () => {
    if (!tenantId) return;
    try {
      const [tplRes, catRes] = await Promise.all([
        agentsApi.verticalTemplates(tenantId),
        agentsApi.verticalTemplateCategories(tenantId),
      ]);
      setTemplates(tplRes.data);
      setCategories(catRes.data);
    } catch {
      setError('Não foi possível carregar os templates.');
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => { void load(); }, [load]);

  const filtered = templates.filter((t) => {
    if (activeCategory !== 'all' && t.category !== activeCategory) return false;
    if (search) {
      const q = search.toLowerCase();
      return t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q) || t.category.includes(q);
    }
    return true;
  });

  return (
    <div className="page-container space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-display font-semibold text-foreground">Marketplace de Agentes</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">Escolha um template especializado e crie seu agente em minutos.</p>
        </div>
        <button
          onClick={() => router.push(`/agentes/novo`)}
          className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm text-muted-foreground hover:text-foreground hover:border-primary/50 transition-colors"
        >
          <Bot className="h-4 w-4" /> Agente em branco
        </button>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar template: pizzaria, odonto, consórcio…"
          className="w-full rounded-xl border border-border bg-surface-1 pl-9 pr-4 py-2.5 text-sm focus:border-primary/50 focus:outline-none"
        />
      </div>

      {/* Category filters */}
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setActiveCategory('all')}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              activeCategory === 'all'
                ? 'bg-primary text-primary-foreground'
                : 'bg-surface-2 text-muted-foreground hover:text-foreground border border-border'
            }`}
          >
            Todos <span className="opacity-70">({templates.length})</span>
          </button>
          {categories.map((cat) => {
            const count = templates.filter((t) => t.category === cat.slug).length;
            return (
              <button
                key={cat.slug}
                onClick={() => setActiveCategory(cat.slug)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeCategory === cat.slug
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-surface-2 text-muted-foreground hover:text-foreground border border-border'
                }`}
              >
                {CATEGORY_ICONS[cat.slug] ?? <span>{cat.icon}</span>}
                {cat.label}
                <span className="opacity-70">({count})</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Content */}
      {error && <p className="rounded-lg bg-neural-danger/10 p-3 text-sm text-neural-danger">{error}</p>}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="neural-card h-48 animate-pulse bg-surface-2" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="neural-card p-10 text-center space-y-2">
          <Bot className="h-8 w-8 text-muted-foreground mx-auto" />
          <p className="text-sm font-semibold text-foreground">Nenhum template encontrado</p>
          <p className="text-xs text-muted-foreground">Tente outra categoria ou busca.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filtered.map((tpl) => (
            <TemplateCard key={tpl.slug} tpl={tpl} onSelect={setSelectedTpl} />
          ))}
        </div>
      )}

      {/* Onboarding modal */}
      {selectedTpl && tenantId && (
        <OnboardingModal
          template={selectedTpl}
          tenantId={tenantId}
          onClose={() => setSelectedTpl(null)}
          onCreated={(agentId) => {
            setSelectedTpl(null);
            router.push(`/agentes/${agentId}`);
          }}
        />
      )}
    </div>
  );
}
