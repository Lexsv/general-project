FROM node:24-alpine AS build
WORKDIR /app
ENV CI=true
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:24-alpine AS frontend
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist/web ./dist
COPY infrastructure/frontend.mjs ./infrastructure/frontend.mjs
USER node
EXPOSE 8080
CMD ["node", "infrastructure/frontend.mjs"]

FROM node:24-alpine AS backend
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache mupdf-tools
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/api/ ./
COPY package.json ./
COPY infrastructure/backend.mjs ./infrastructure/backend.mjs
RUN mkdir -p data && chown node:node data
USER node
VOLUME /app/data
CMD ["node", "infrastructure/backend.mjs"]
