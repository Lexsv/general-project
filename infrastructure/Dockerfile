FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
ENV CI=true
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# Neither runtime needs package managers or their bundled dependencies.
FROM node:24-alpine AS runtime
RUN apk add --no-cache --upgrade 'busybox>=1.38.0-r10' 'busybox-binsh>=1.38.0-r10' 'ssl_client>=1.38.0-r10'
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

FROM runtime AS frontend
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist/web ./dist
COPY infrastructure/frontend.mjs ./infrastructure/frontend.mjs
USER node
EXPOSE 8080
CMD ["node", "infrastructure/frontend.mjs"]

FROM node:24-alpine AS dependencies
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM runtime AS backend
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache mupdf-tools
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist/api/ ./
COPY package.json ./
COPY infrastructure/backend.mjs ./infrastructure/backend.mjs
RUN mkdir -p data monitoring && chown node:node data monitoring
USER node
VOLUME /app/data
CMD ["node", "infrastructure/backend.mjs"]
