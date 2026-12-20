# syntax=docker/dockerfile:1
# The Patzer MCP server as a standalone stdio container.
#
# Build from the repository root: integrations/mcp/tsconfig.json extends
# ../../tsconfig.base.json, so the base config has to be in the context.
#   docker build -f integrations/mcp/Dockerfile -t patzer-mcp .
#
# The io.modelcontextprotocol.server.name annotation is what the official MCP
# Registry checks to prove the image belongs to the server.json entry, so it
# must stay in the final stage. See integrations/mcp/server.json.

FROM node:20-bookworm-slim AS deps
WORKDIR /build
COPY integrations/mcp/package.json integrations/mcp/package-lock.json ./integrations/mcp/
RUN npm ci --prefix integrations/mcp --omit=dev --no-audit --no-fund

FROM node:20-bookworm-slim AS builder
WORKDIR /build
COPY tsconfig.base.json ./tsconfig.base.json
COPY integrations/mcp/package.json integrations/mcp/package-lock.json integrations/mcp/tsconfig.json ./integrations/mcp/
RUN npm ci --prefix integrations/mcp --no-audit --no-fund
COPY integrations/mcp/src ./integrations/mcp/src
RUN npm run build --prefix integrations/mcp

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /build/integrations/mcp/node_modules ./node_modules
COPY --from=builder /build/integrations/mcp/dist ./dist
COPY integrations/mcp/package.json integrations/mcp/README.md ./

LABEL org.opencontainers.image.title="Patzer MCP server" \
      org.opencontainers.image.description="Read-only MCP server for a self-hosted Patzer chess archive" \
      org.opencontainers.image.source="https://github.com/SikamikanikoBG/patzer" \
      org.opencontainers.image.licenses="MIT" \
      io.modelcontextprotocol.server.name="io.github.sikamikanikobg/patzer-mcp"

USER node
ENTRYPOINT ["node", "dist/stdio.js"]
