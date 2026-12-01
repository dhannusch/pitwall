# A stand-in for the agent's computer: Linux, headless, no TTY, clean home.
FROM node:22-bookworm-slim

ARG CLAUDE_VERSION=2.1.104
ARG CODEX_VERSION=0.172.0

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates procps ripgrep \
 && rm -rf /var/lib/apt/lists/*

RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_VERSION} @openai/codex@${CODEX_VERSION} \
 && npm cache clean --force

# The node image ships a non-root "node" user with an empty home.
# CODEX_HOME is created here so a named volume mounted on it inherits node's ownership.
RUN mkdir -p /home/node/.codex /spike/out && chown -R node:node /home/node /spike
USER node
ENV HOME=/home/node CODEX_HOME=/home/node/.codex
WORKDIR /spike

COPY --chown=node:node ask-mcp.mjs drivers.mjs fake-bot.mjs run.mjs ./

CMD ["node", "run.mjs", "all", "all"]
