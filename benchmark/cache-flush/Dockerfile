FROM node:24.18.0-bookworm-slim

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV PONDER_TELEMETRY_DISABLED=true

RUN corepack enable && corepack prepare pnpm@11.0.0 --activate

WORKDIR /workspace
COPY . .

RUN pnpm install --frozen-lockfile
RUN pnpm --filter ponder... build

CMD ["node", "packages/core/dist/esm/bin/ponder.js", "--root", "benchmark/cache-flush/app", "start", "--schema", "benchmark", "--hostname", "0.0.0.0", "--log-format", "json", "--log-level", "info"]
