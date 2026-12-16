# syntax=docker/dockerfile:1.7
# API NestJS. Build a partir da raiz do monorepo:
#   docker build -f apps/api/Dockerfile .
# Migrations: node dist/database/migrate.js (mesma imagem).

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@9.12.1 --activate
WORKDIR /repo

FROM base AS builder
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
RUN pnpm --filter @walletz/api build
# Só dependências de produção, com node_modules plano (sem symlinks do workspace).
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm --filter @walletz/api deploy --prod /out \
 && rm -rf /out/dist /out/src \
 && cp -r apps/api/dist /out/dist \
 && cp -r apps/api/src/database/migrations /out/dist/database/migrations

FROM node:24-bookworm-slim AS runner
ARG META_APP_ID
ARG META_APP_SECRET
ARG META_SOCIAL_VERIFY_TOKEN
ARG MICROSOFT_OAUTH_CLIENT_ID
ARG MICROSOFT_OAUTH_CLIENT_SECRET
ARG MICROSOFT_OAUTH_TENANT_ID=common
ARG MICROSOFT_OAUTH_REDIRECT_URI
ARG LINKEDIN_CLIENT_ID
ARG LINKEDIN_CLIENT_SECRET
ARG LINKEDIN_ORG_CLIENT_ID
ARG LINKEDIN_ORG_CLIENT_SECRET
ENV NODE_ENV=production \
    PORT=3001 \
    META_APP_ID=${META_APP_ID} \
    META_APP_SECRET=${META_APP_SECRET} \
    META_SOCIAL_VERIFY_TOKEN=${META_SOCIAL_VERIFY_TOKEN} \
    WHATSAPP_WEB_ENABLED=true \
    MICROSOFT_OAUTH_CLIENT_ID=${MICROSOFT_OAUTH_CLIENT_ID} \
    MICROSOFT_OAUTH_CLIENT_SECRET=${MICROSOFT_OAUTH_CLIENT_SECRET} \
    MICROSOFT_OAUTH_TENANT_ID=${MICROSOFT_OAUTH_TENANT_ID} \
    MICROSOFT_OAUTH_REDIRECT_URI=${MICROSOFT_OAUTH_REDIRECT_URI} \
    LINKEDIN_CLIENT_ID=${LINKEDIN_CLIENT_ID} \
    LINKEDIN_CLIENT_SECRET=${LINKEDIN_CLIENT_SECRET} \
    LINKEDIN_ORG_CLIENT_ID=${LINKEDIN_ORG_CLIENT_ID} \
    LINKEDIN_ORG_CLIENT_SECRET=${LINKEDIN_ORG_CLIENT_SECRET}
WORKDIR /app
COPY --from=builder --chown=node:node /out ./
# StorageService grava os arquivos da base de conhecimento em ./uploads
# (montado como volume no compose de produção).
RUN mkdir -p /app/uploads && chown node:node /app/uploads
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]
