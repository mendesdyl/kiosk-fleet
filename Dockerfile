# syntax=docker/dockerfile:1

# ---- build -------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
# Toolchain only in the build stage, as a fallback if no prebuilt better-sqlite3 binary exists.
RUN apk add --no-cache python3 make g++
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
RUN pnpm run build && pnpm prune --prod --ignore-scripts \
 # keep only the compiled sqlite addon: drop C sources and build intermediates
 && for d in node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3; do \
      rm -rf "$d/deps" "$d/src" "$d/build/Release/obj" "$d/build/Release/obj.target" "$d/build/Release/.deps" "$d/build/deps"; \
    done \
 && rm -rf node_modules/.pnpm/@types+* \
 && find node_modules -type f \( -name '*.md' -o -name '*.map' -o -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' \) -delete

# ---- runtime -----------------------------------------------------------
# Plain Alpine (same release as node:22-alpine) plus the node binary only:
# no npm/yarn/corepack, no compilers.
FROM alpine:3.24
RUN apk add --no-cache libstdc++ libgcc tini \
 && addgroup -g 1000 node && adduser -u 1000 -G node -s /sbin/nologin -D node \
 && mkdir -p /data && chown node:node /data
COPY --from=build /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/data/kiosk-fleet.db
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/src/index.js"]
