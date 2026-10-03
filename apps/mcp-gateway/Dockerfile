# ── Build stage ──────────────────────────────────────────────────────────────
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /app

# Copy manifests first for better layer caching.
COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/mcp-gateway ./apps/mcp-gateway

RUN pnpm install --frozen-lockfile=false
RUN pnpm --filter "@super-mcp/mcp-gateway..." run build

# ── Runtime stage ────────────────────────────────────────────────────────────
FROM node:22-alpine AS runtime
RUN corepack enable
WORKDIR /app
ENV NODE_ENV=production

COPY pnpm-workspace.yaml package.json ./
COPY packages ./packages
COPY apps/mcp-gateway ./apps/mcp-gateway
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/mcp-gateway/dist ./apps/mcp-gateway/dist

RUN pnpm install --prod --frozen-lockfile=false

EXPOSE 8787
CMD ["node", "apps/mcp-gateway/dist/server.js"]
