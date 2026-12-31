FROM ghcr.io/astral-sh/uv:0.14.0 AS uv
FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node /app
COPY --from=uv /uv /usr/local/bin/uv

WORKDIR /app
ENV UV_PYTHON_DOWNLOADS=never
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node agent_search.py agent_search.py.lock ./
RUN uv sync --locked --script agent_search.py
ENV UV_OFFLINE=1 UV_LOCKED=1

COPY --chown=node:node rag/ ./rag/
COPY --chown=node:node web/ ./web/
EXPOSE 10000
CMD ["node", "rag/server.mjs"]
