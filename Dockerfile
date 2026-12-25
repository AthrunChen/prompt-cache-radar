FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/AthrunChen/prompt-cache-radar" \
      org.opencontainers.image.description="Zero-dependency local diagnostic proxy and read-only stdio MCP server inspecting Anthropic/OpenAI prompt cache hit rates and prefix drift" \
      org.opencontainers.image.licenses="MIT" \
      io.modelcontextprotocol.server.name="io.github.AthrunChen/prompt-cache-radar"
WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src
USER node
ENTRYPOINT ["node", "/app/bin/prompt-cache-radar.mjs", "mcp"]
