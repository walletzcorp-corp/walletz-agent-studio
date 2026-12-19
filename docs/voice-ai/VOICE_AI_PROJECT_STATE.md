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
- [ ] 04 padrões de arquitetura e visuais
- [ ] 05 documentação dos provedores e primeira integração de voz
- [ ] 06–18

## Dependências externas (ainda não disponíveis)
- Chave privada da API Vapi (conta de homologação)
- Número telefônico autorizado e orçamento para as 10 ligações reais
- Ambiente de homologação com banco separado

## Pendências fora do Voice AI
- Chave Anthropic de produção expirou em 17/12; troca é feita pelo painel (Config. IA).
- LinkedIn Community Management API: aguardando aprovação.
