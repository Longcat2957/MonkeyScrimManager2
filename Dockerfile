ARG NODE_IMAGE=node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
ARG APP=web

FROM ${NODE_IMAGE} AS dependencies
ARG APP
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/${APP}/package.json apps/${APP}/package.json
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM dependencies AS source
# CI는 deploy/image-tag.sh로 해당 서비스의 입력만 전달한다.
COPY . .

FROM source AS build
ARG APP
RUN pnpm rebuild esbuild && pnpm --filter "@msm2/${APP}" build

FROM ${NODE_IMAGE} AS runtime
ARG APP
ARG IMAGE_TAG
ARG REVISION=local
LABEL org.opencontainers.image.source="https://github.com/Longcat2957/MonkeyScrimManager2" \
    org.opencontainers.image.title="Monkeybot" \
    org.opencontainers.image.revision="${REVISION}" \
    io.monkeybot.build-input="${IMAGE_TAG}"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencies --chown=node:node /app/package.json ./
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
USER node
WORKDIR /app/apps/${APP}

FROM runtime AS migrate
COPY --from=source --chown=node:node /app/apps/web ./
CMD ["node", "node_modules/drizzle-kit/bin.cjs", "migrate"]

FROM runtime AS application
ARG APP
COPY --from=build --chown=node:node /app/apps/${APP} ./
COPY --from=build --chown=node:node /app/shared /app/shared

FROM application AS bot
CMD ["node", "dist/index.js"]

FROM application AS web
EXPOSE 3000
CMD ["node", "build/index.js"]
