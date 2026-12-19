# Walletz Voice AI — estado do projeto

Atualizado em 2026-12-19.

## Regras da execução
- Módulo nativo do Agent Studio existente. Sem novo repositório, login, banco ou Luna.
- Preservar WhatsApp e demais canais. Voice AI desativado por padrão.
- Nada vai para produção sem autorização expressa de Emmanuel (inclui push em `master`, que dispara deploy).
- Sem comprar número, contratar plano ou fazer ligação paga sem autorização.

## Repositório
- `C:\Users\emman\Desktop\walletz-med` — `walletzcorp-corp/walletz-agent-studio`
- Branch: `feature/walletz-voice-ai`
- Commit de origem: `5f572ee` (igual a `origin/master` em 2026-12-18)
- Ponto de recuperação: tag local `checkpoint/pre-voice-ai-2026-12-18`

## Rollback
Nada da branch está em produção. Para descartar: `git switch master`.
O código anterior está na tag de recuperação.

## Linha de base (antes de qualquer alteração)
Evidências em `docs/voice-ai/reports/`.

| Verificação | Resultado |
|---|---|
| `pnpm install --frozen-lockfile` | OK |
| Typecheck api / web | 0 erros / 0 erros |
| Lint api (ESLint sem `--fix`) / web (`next lint`) | OK / OK |
| Testes unitários api (Jest) | 19 suítes, 184 testes aprovados |
| Testes de integração, segurança, isolamento | NÃO VERIFICADO (exigem banco) |
| Fluxos manuais (CT001–CT025) | NÃO VERIFICADO |

Antes do `pnpm install` o checkout estava sem dependências; os erros vistos então não eram do código.

## Fases
- [x] 01–03 auditoria git, ponto de recuperação, linha de base automatizada
- [~] 04 padrões: backend (módulo, RBAC, flag, credencial cifrada) e front (menu, integrações) mapeados
- [~] 05 Vapi: validação de chave pela documentação oficial (`GET /phone-number`); webhooks ainda não implementados
- [~] 06 categoria Telefonia e card Vapi: implementados, sem verificação visual
- [~] 07 canal Voice AI no menu: tela de conexão apenas
- [ ] 08 números e vínculo com agentes
- [ ] 09 conhecimento e ferramentas do agente na chamada
- [ ] 10 chamadas recebidas, agenda, transferência
- [ ] 11 histórico, custos, billing
- [ ] 12–18 testes finais, simulações, ligações reais, homologação

## Situação do candidato atual
- Typecheck, lint e build: OK. Testes api: 194/194 (184 anteriores + 10 novos).
- Migration 0015: testada em cluster Postgres descartável (aplicar, reaplicar, unicidade, rollback).
- NÃO VERIFICADO: tela no navegador, API completa com banco (o Postgres local não tem pgvector),
  validação com uma chave Vapi real, regressão manual dos canais.
- Parecer: NO GO para produção (implementação parcial).

## Como liberar o Voice AI para um cliente
Painel de administração da plataforma, exceção de recurso `voice` = verdadeiro na organização.
O painel web de administração pode não listar o recurso ainda; a API de exceção já o aceita.

## Próxima atividade
Fase 08: `voice_phone_numbers` + `voice_agent_settings`, importar números da conta Vapi e vincular agente;
depois o webhook da Vapi autenticado por segredo (header), idempotente por id da chamada.
Antes, confirmar na documentação o formato de `assistant-request`, `tool-calls` e `end-of-call-report`.
Referências: docs.vapi.ai/server-url/events e /server-url/server-authentication.

## Dependências externas (ainda não disponíveis)
- Chave privada da API Vapi (conta de homologação)
- Número telefônico autorizado e orçamento para as 10 ligações reais
- Ambiente de homologação com banco separado (com pgvector)

## Pendências fora do Voice AI
- Chave Anthropic de produção expirou em 17/12; troca é feita pelo painel (Config. IA).
- LinkedIn Community Management API: aguardando aprovação.
