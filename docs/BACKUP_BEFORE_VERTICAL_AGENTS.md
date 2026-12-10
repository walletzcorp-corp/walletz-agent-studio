# Backup — Before Vertical Agents & WhatsApp Multi-Provider

**Date:** 2026-12-10  
**Author:** Emmanuel de Paula

## Checkpoint

| Item | Value |
|------|-------|
| Original branch | `master` |
| Commit at backup point | `0eb83fcc11c90cd82afc0fb46b06cc4851e705b7` |
| Backup branch | `backup/pre-vertical-agents-whatsapp-web-2026-12-10` |
| Backup tag | `backup-agent-studio-before-verticals-2026-12-10` |
| Multi-provider commit | `ad69a8d` |
| Remote | `https://github.com/walletzcorp-corp/walletz-agent-studio` |

## Modified Files (multi-provider work)

```
apps/api/package.json                              — Baileys dep
apps/api/src/database/schema/whatsapp.ts           — nullable Meta fields, new statuses, provider column
apps/api/src/database/migrations/0009_whatsapp-multi-provider.sql — NEW
apps/api/src/modules/whatsapp/dto/connect-account.dto.ts — ConnectWhatsappWebDto, ConnectBspDto
apps/api/src/modules/whatsapp/whatsapp.controller.ts — QR SSE, /web/connect, /providers endpoints
apps/api/src/modules/whatsapp/whatsapp.module.ts   — new providers registered
apps/api/src/modules/whatsapp/whatsapp.service.ts  — gateway integration, assertMetaAccount, connectWhatsappWeb
apps/api/src/modules/whatsapp/gateway/whatsapp-gateway.service.ts — NEW
apps/api/src/modules/whatsapp/providers/interfaces/whatsapp-provider.interface.ts — NEW
apps/api/src/modules/whatsapp/providers/meta-cloud/meta-cloud.provider.ts — NEW
apps/api/src/modules/whatsapp/providers/whatsapp-web/whatsapp-web.provider.ts — NEW (Baileys)
apps/api/src/modules/whatsapp/providers/bsp/bsp.provider.ts — NEW (stub)
apps/api/src/modules/whatsapp/types/provider.types.ts — NEW
apps/api/src/modules/whatsapp/__tests__/whatsapp-webhook-queue.spec.ts — fixed gateway mock
apps/web/package.json                              — qrcode dep
apps/web/src/lib/whatsapp-api.ts                   — multi-provider types + API methods
apps/web/src/app/(dashboard)/canais/whatsapp/page.tsx — ProviderSelector, QrConnectForm
pnpm-lock.yaml
```

## Database

- **Engine:** PostgreSQL 16 (via Docker Compose, local volume `.pgdata/`)
- **ORM:** Drizzle ORM
- **Migration added:** `0009_whatsapp-multi-provider.sql`
- **What it does:**
  - Adds `provider` TEXT NOT NULL DEFAULT 'meta_cloud' to `whatsapp_accounts`
  - Adds `encrypted_session_data` TEXT (Baileys auth state)
  - Makes `phone_number_id`, `waba_id`, `access_token`, `verify_token` nullable
  - Adds enum values `waiting_qr`, `reconnecting` to `wa_account_status`
  - Adds index on `provider`

## Rollback Procedure

```bash
# 1. Return to pre-backup state on master
git checkout master
git reset --hard backup-agent-studio-before-verticals-2026-12-10

# 2. Revert DB migration (run against your DB)
ALTER TABLE "whatsapp_accounts" DROP COLUMN IF EXISTS "provider";
ALTER TABLE "whatsapp_accounts" DROP COLUMN IF EXISTS "encrypted_session_data";
ALTER TABLE "whatsapp_accounts" ALTER COLUMN "phone_number_id" SET NOT NULL;
ALTER TABLE "whatsapp_accounts" ALTER COLUMN "waba_id" SET NOT NULL;
ALTER TABLE "whatsapp_accounts" ALTER COLUMN "access_token" SET NOT NULL;
ALTER TABLE "whatsapp_accounts" ALTER COLUMN "verify_token" SET NOT NULL;
DROP INDEX IF EXISTS "whatsapp_accounts_provider_idx";
-- Note: PostgreSQL does not support dropping enum values; the new values are harmless.

# 3. Reinstall deps
pnpm install

# 4. Restart services
pnpm dev
```

## Environment Variables Added

```
WHATSAPP_META_ENABLED=true       # default true — set false to disable Meta Cloud provider
WHATSAPP_WEB_ENABLED=true        # set true to enable QR Code provider (experimental)
WHATSAPP_BSP_ENABLED=false       # BSP provider stub, disabled by default
WHATSAPP_WEB_EXPERIMENTAL=true   # marks QR as experimental in UI
WHATSAPP_WEB_GLOBAL_KILL_SWITCH=false  # set true to disable all QR connections globally
WHATSAPP_SESSION_ENCRYPTION_KEY= # 32-char hex key for AES-256-GCM session encryption
```

## Existing Integrations Preserved

- Meta Cloud API webhook: **unchanged**
- WABA / Phone Number ID / App Secret handling: **unchanged**
- Existing `whatsapp_accounts` rows with Meta: **unaffected** (nullable fields keep existing data)
- Outbound via Meta: **unchanged**
- Inbound webhook handler: **unchanged**
