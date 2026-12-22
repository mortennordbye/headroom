# syntax=docker/dockerfile:1

# Node 26 "Lithium" is the active LTS line (security-supported into 2029). Both
# stages share one base so a build pulls a single image and Dependabot has a
# single digest to keep fresh. Dependabot is pinned off Docker major bumps
# (.github/dependabot.yml) so this can't drift onto a non-LTS release.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base

# Stage 1: build frontend
FROM base AS frontend-build
WORKDIR /app
COPY package*.json ./
# Cache-mount the npm download dir so a rebuild (or a lockfile change) reuses
# already-fetched tarballs instead of re-downloading them.
RUN --mount=type=cache,target=/root/.npm npm ci
# Copy ONLY the frontend build inputs (not `.`), so editing server/, mcp/ or docs
# doesn't invalidate this layer and force a full `npm run build` every time. The
# build reads src/, public/, index.html, the tsconfigs and the vite config.
COPY tsconfig*.json vite.config.ts index.html ./
COPY src ./src
COPY public ./public
RUN npm run build:web

# Stage 2: bundle the monthly work the server runs each morning (mcp/monthlyWork.ts
# and the src/lib code it calls), and the reminder pushes (mcp/reminderPush.ts),
# each into one CommonJS file. Built on top of stage 1
# for its node_modules (esbuild) and src/, so mcp/ changes only redo this step.
FROM frontend-build AS server-build
COPY mcp ./mcp
RUN npm run build:server

# Stage 3: production
FROM base
WORKDIR /app
# The upgrade brings in Alpine fixes that the base image was built without.
# su-exec lets the entrypoint drop from root to `node` after fixing volume perms.
RUN apk upgrade --no-cache && apk add --no-cache su-exec
COPY server/package*.json ./
# better-sqlite3 >=13 ships prebuilt musl binaries for both arches we build, so
# `--ignore-scripts` skips the node-gyp rebuild npm would otherwise trigger for
# any package with a binding.gyp. That drops the python3/make/g++ toolchain layer
# entirely — faster builds, smaller attack surface. None of the four runtime
# dependencies needs an install script for anything else.
#
# The prune then drops what only a from-source build would have needed: the other
# seven platforms' prebuilt binaries and the bundled SQLite amalgamation, about
# 24 MB that nothing can reach at runtime.
#
# The trade-off in both is that a mistake would surface at runtime rather than at
# build time, so the last step loads the addon: if the prebuild is missing or the
# prune took too much, the build breaks loudly right here.
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts \
  && keep="$(node -p "require('node:path').basename(require('/app/node_modules/better-sqlite3/lib/binding').getPrebuildPath())")" \
  && find node_modules/better-sqlite3/prebuilds -name '*.node' ! -name "$keep" -delete \
  && rm -rf node_modules/better-sqlite3/deps node_modules/better-sqlite3/src \
  && node -e "require('better-sqlite3')"
# The runtime only runs `node`. Drop npm, npx and corepack so their bundled
# dependencies are not in the image to carry advisories.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
  /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
# Wildcard rather than a file-per-line list, so adding a server module doesn't
# silently ship an image missing it. `*.js` can't match server/node_modules (the
# glob doesn't cross `/`) and .dockerignore keeps *.test.js out of the context.
COPY server/*.js server/docker-entrypoint.sh ./
# postnummer.js reads ./data/postnummer.tsv relative to its own dir (/app).
COPY server/data ./data
COPY --from=frontend-build /app/dist ./dist
COPY --from=server-build /app/server/monthlyWork.bundle.js /app/server/reminderPush.bundle.js ./
RUN chmod +x docker-entrypoint.sh && mkdir -p /data && chown -R node:node /app /data
ENV DATA_DIR=/data
# Local time for the months and the morning run of the monthly work (monthlyWorkJob.js),
# so the server's month matches the app's in Norway. Node carries its own zone data.
ENV TZ=Europe/Oslo
# Commit SHA baked at build time (CI passes --build-arg BUILD_SHA=<sha>); surfaced
# via /api/version. Defaults to 'dev' for local `docker build` without the arg.
ARG BUILD_SHA=dev
ENV BUILD_SHA=$BUILD_SHA
EXPOSE 3001
# Same check as docker-compose.yml, so a plain `docker run` reports health too.
# It follows PORT and BIND_HOST, so changing either keeps the check working.
# Node has no curl/wget in the alpine image; use the runtime itself.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const h=process.env.BIND_HOST;const host=!h||h==='0.0.0.0'||h==='::'?'127.0.0.1':h.includes(':')?'['+h+']':h;fetch('http://'+host+':'+(process.env.PORT||3001)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# The entrypoint fixes /data ownership (root → node) then execs the app as the
# non-root `node` user. It is the only code that runs as root, briefly, at start.
ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node", "index.js"]
