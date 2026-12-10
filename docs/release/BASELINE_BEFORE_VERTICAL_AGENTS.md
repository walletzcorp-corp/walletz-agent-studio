# Baseline — Before Vertical Agents

**Date:** 2026-12-10  
**Branch:** master  
**Commit:** ad69a8d (multi-provider commit)

## Results

| Check | Status | Notes |
|-------|--------|-------|
| `pnpm install` | PASS | Dependencies installed |
| API typecheck | PASS | 0 errors |
| Web typecheck (src/) | PASS | 0 src/ errors; .next/types stale cache = PRE-EXISTING |
| API lint | FAIL (PRE-EXISTING) | ESLint v9 config migration needed — existed before this work |
| API unit tests | PASS | 139/139 |
| Web build | PASS | Next.js build succeeds |
| DB migration 0009 | PENDING | Requires manual `pnpm db:migrate` approval |

## Pre-Existing Issues

- **ESLint v9**: `eslint.config.js` not found — project uses `.eslintrc.*` format, incompatible with ESLint 9. Pre-dates this work (same error on `backup-agent-studio-before-verticals-2026-12-10` tag).
- **`.next/types`**: Stale generated type declarations from a previous Next.js build. Clears on `pnpm build`.

## Multi-Provider Work Summary

- WhatsApp Gateway routing layer
- MetaCloud, WhatsAppWeb, BSP providers
- QR SSE endpoint
- DB schema + migration (pending apply)
- Frontend ProviderSelector + QrConnectForm
