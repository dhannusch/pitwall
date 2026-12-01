# A Linux container for the live checks in daemon/scripts, with both CLIs installed and this repo built.
#
# Build and start it from the repo root:
#   docker build -t pitwall-live -f scripts/container/Dockerfile .
#   docker run -it --name pitwall-live pitwall-live
#
# Inside, log in to each tool once, then run a check:
#   claude                       # complete the login, then exit
#   codex login --device-auth
#   node daemon/scripts/cli-live.ts
#
# The logins live in the container, so reuse it with `docker start -ai pitwall-live` instead of a new run.
FROM node:24-bookworm

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# The versions the drivers were built and checked against.
RUN npm install -g @anthropic-ai/claude-code@2.1.104 @openai/codex@0.172.0

USER node
WORKDIR /home/node/pitwall
RUN git config --global user.name "pitwall-live" \
  && git config --global user.email "pitwall-live@example.invalid"

COPY --chown=node:node package.json package-lock.json tsconfig.json ./
COPY --chown=node:node protocol/ protocol/
COPY --chown=node:node daemon/package.json daemon/tsconfig.json daemon/
COPY --chown=node:node daemon/src/ daemon/src/
COPY --chown=node:node daemon/scripts/ daemon/scripts/
COPY --chown=node:node dashboard/package.json dashboard/
RUN npm ci

CMD ["bash"]
