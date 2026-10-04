# Super MCP production image. Gateway and worker are commands in one build.
# Tag a digest at deploy time. Do not run this as :latest.
FROM node:22.23.3-alpine AS build
RUN corepack enable
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/mcp-gateway ./apps/mcp-gateway
COPY connectors ./connectors

RUN pnpm install --frozen-lockfile
RUN pnpm --filter "@super-mcp/mcp-gateway..." --filter "@super-mcp/operations..." run build

FROM node:22.23.3-alpine AS runtime
RUN corepack enable
WORKDIR /app
ENV NODE_ENV=production

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages ./packages
COPY apps/mcp-gateway ./apps/mcp-gateway
COPY connectors ./connectors
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/mcp-gateway/dist ./apps/mcp-gateway/dist

RUN pnpm install --prod --frozen-lockfile \
  && chown -R node:node /app
USER node

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.MCP_GATEWAY_PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/mcp-gateway/dist/server.js"]
