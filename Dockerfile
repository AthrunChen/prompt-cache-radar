FROM node:22-alpine
LABEL io.modelcontextprotocol.server.name="io.github.AthrunChen/prompt-cache-radar"
WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src
USER node
ENTRYPOINT ["node", "/app/bin/prompt-cache-radar.mjs", "mcp"]
