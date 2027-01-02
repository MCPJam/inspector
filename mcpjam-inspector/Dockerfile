# Use specific Node.js version to match local/CI runtimes and dependency engines.
# Keep it equal to .nvmrc and CI's NODE_VERSION. The Container Scan workflow's
# gate verifies the Debian layer on every change. UNPINNED build-time apt/npm
# upgrades are not the way to fix base-image CVEs here — Railway caches that
# layer while CI rebuilds cold, so the scanned image silently drifts from the
# deployed one. A pinned version (the ca-certificates step below) is deterministic
# either way. There are three pins to re-evaluate when the weekly Container Scan
# fails on a fixable CRITICAL: this one for the Debian/Node base, the apt
# versions in the base stage for Debian fixes newer than that base, and the npm
# pin plus its tar overlay there for npm's bundled dependencies.
ARG NODE_VERSION=24.22.3

# Debian (glibc) base, not Alpine (musl): Playwright's Chromium is built
# against glibc and will not launch on musl. Widget-probe rendering (synthetic
# monitors + browser-render evals) needs a launchable Chromium in this image.
FROM node:${NODE_VERSION}-bookworm-slim AS base
WORKDIR /usr/src/app

# The base image's npm is behind the releases that bundle patched undici,
# http-cache-semantics, brace-expansion and ip-address; npm 11.21.3 carries all
# four. No npm release bundles tar 8 yet (npm 12 still asks for ^7.5.22), and
# tar 8 dropped the stream API npm calls, so it cannot be overlaid. Overlay the
# last tar 7 instead. Only self-hosted images keep this npm: the final stage
# removes it from hosted ones.
# Everything here is pinned, so a Railway cache hit and a cold CI build produce
# the same bytes. Delete this step once the NODE_VERSION pin bundles npm 11.21.3
# or later. The first command fails the build at that point, so it cannot pass
# unnoticed. The npm cache is cleared because this stage ships.
RUN node -e 'const d="/usr/local/lib/node_modules/npm",v=require(d+"/package.json").version;if(require(d+"/node_modules/semver").gte(v,"11.21.3")){console.error("base npm "+v+" is at or past the npm@11.21.3 pin: re-evaluate the npm pin and the tar overlay");process.exit(1)}' \
    && npm install -g npm@11.21.3 --no-audit --no-fund \
    && cd /tmp \
    && npm pack tar@7.5.24 --loglevel=error \
    && tar -xzf tar-7.5.24.tgz \
    && rm -rf /usr/local/lib/node_modules/npm/node_modules/tar \
    && mv package /usr/local/lib/node_modules/npm/node_modules/tar \
    && rm /tmp/tar-7.5.24.tgz \
    && npm cache clean --force

# sentry-cli uses the system trust store, absent from bookworm-slim. Install
# it for both build-time uploads and runtime HTTPS without disabling TLS checks.
# The other packages are in the base image already, at versions with published
# security fixes: util-linux, shadow, PAM, glibc, zstd and zlib. Drop them once
# the NODE_VERSION pin's image ships these versions.
# Pinned, as the header above explains; the install fails loudly once a later
# security update replaces one of these versions in the archive.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates=20250419~deb12u2 \
      bsdutils=1:2.38.1-5+deb12u4 \
      libblkid1=2.38.1-5+deb12u4 \
      libmount1=2.38.1-5+deb12u4 \
      libsmartcols1=2.38.1-5+deb12u4 \
      libuuid1=2.38.1-5+deb12u4 \
      mount=2.38.1-5+deb12u4 \
      util-linux=2.38.1-5+deb12u4 \
      util-linux-extra=2.38.1-5+deb12u4 \
      login=1:4.13.1+dfsg1-0+deb12u1 \
      passwd=1:4.13.1+dfsg1-0+deb12u1 \
      libpam0g=1.5.2-6+deb12u3 \
      libpam-modules=1.5.2-6+deb12u3 \
      libpam-modules-bin=1.5.2-6+deb12u3 \
      libpam-runtime=1.5.2-6+deb12u3 \
      libc6=2.36-9+deb12u15 \
      libc-bin=2.36-9+deb12u15 \
      libzstd1=1.5.4+dfsg2-5+deb12u1 \
      zlib1g=1:1.2.13.dfsg-1+deb12u1 \
    && test -s /etc/ssl/certs/ca-certificates.crt \
    && rm -rf /var/lib/apt/lists/*

################################################################################
# Install workspace dependencies with a single root lockfile.
FROM base AS deps

# The `playwright` package's postinstall would pull Chromium into this layer,
# but the runtime image installs its own copy (final stage) into a known,
# COPY-free location — so skip the duplicate download here. This also keeps
# `npm ci` from failing in build environments that don't allowlist
# cdn.playwright.dev; only the explicit install in the final stage needs it.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

COPY package.json package-lock.json ./
COPY evaluators/package.json ./evaluators/package.json
COPY sdk/package.json ./sdk/package.json
COPY cli/package.json ./cli/package.json
COPY design-system/package.json ./design-system/package.json
COPY chat-ui/package.json ./chat-ui/package.json
COPY widget-react/package.json ./widget-react/package.json
COPY mcpjam-inspector/package.json ./mcpjam-inspector/package.json
COPY mcpjam-inspector/scripts/patch-harness-approvals.mjs ./mcpjam-inspector/scripts/patch-harness-approvals.mjs

COPY soundcheck/package.json ./soundcheck/package.json
COPY mcp/package.json ./mcp/package.json
COPY slack-app/package.json ./slack-app/package.json
COPY surface-core/package.json ./surface-core/package.json
COPY discord-app/package.json ./discord-app/package.json
COPY vitest/package.json ./vitest/package.json
COPY testing/package.json ./testing/package.json
COPY python/package.json ./python/package.json

RUN npm ci --legacy-peer-deps

################################################################################
# Keep test/build tools out of the shipped image while retaining workspace links.
FROM deps AS production-deps
RUN npm prune --omit=dev --ignore-scripts --legacy-peer-deps --no-audit --no-fund

################################################################################
# Build the inspector and its workspace dependencies.
FROM deps AS server-build

ENV NODE_OPTIONS="--max-old-space-size=4096"

ARG VITE_MCPJAM_HOSTED_MODE
ARG VITE_ENVIRONMENT
ARG VITE_MCPJAM_NONPROD_LOCKDOWN
ARG VITE_MCPJAM_EMPLOYEE_EMAIL_DOMAINS
ARG VITE_WORKOS_API_HOSTNAME
ARG VITE_STRIPE_PUBLISHABLE_KEY
ARG VITE_CONVEX_URL
ARG VITE_WORKOS_CLIENT_ID
ARG VITE_MCPJAM_SANDBOX_ORIGIN
ARG VITE_MCPJAM_VIEW_MOUNT
ARG VITE_MCPJAM_VIEW_SUBDOMAINS
# Not a VITE_ var — it is never bundled. `sentryVitePlugin` in
# client/vite.config.ts reads it at BUILD time to upload source maps for the
# release, and without it every hosted prod stack trace stays minified
# (`index-<hash>.js:8:117100`) while Sentry falls back to scraping the asset
# URL, which the SPA answers with index.html. Absent, the plugin warns and
# skips the upload, so local and desktop builds are unaffected. `build:server`
# reads it the same way for the server's maps.
#
# Railway supplies build-time service variables as ARGs. Its Dockerfile builder
# supports only cache mounts. Docker Hub uploads from an ephemeral container
# after building this stage, so its token never enters the build. The ARG stays
# in this build stage, never written to disk or promoted to ENV. The runtime
# image below is a separate stage that copies artifacts rather than layers. It
# would surface in this stage's build history and in `mode=max` provenance,
# neither of which Railway publishes. Mark the variable Sealed in Railway so it
# is not readable back out of the dashboard or API.
ARG SENTRY_AUTH_TOKEN
# Same handling as SENTRY_AUTH_TOKEN, for `@posthog/rollup-plugin` in the same
# config: a PostHog personal API key with error tracking write. Absent, the
# plugin is disabled and PostHog exceptions stay unsymbolicated.
ARG POSTHOG_PERSONAL_API_KEY

COPY evaluators ./evaluators
RUN npm run build -w @mcpjam/evaluators

COPY sdk/tsconfig.json sdk/tsup.config.ts sdk/package.json ./sdk/
COPY cli/package.json ./cli/package.json
COPY mcpjam-inspector/tsconfig.json mcpjam-inspector/package.json ./mcpjam-inspector/
COPY mcpjam-inspector/lib/tsconfig.json mcpjam-inspector/lib/tsup.config.ts ./mcpjam-inspector/lib/
COPY mcpjam-inspector/server/tsconfig.json mcpjam-inspector/server/tsup.config.ts ./mcpjam-inspector/server/
COPY mcpjam-inspector/bin ./mcpjam-inspector/bin
COPY mcpjam-inspector/shared ./mcpjam-inspector/shared
# Telemetry catalogs are build outputs. The SDK build writes the SDK catalog
# here (no server or client yet); `build:server`'s pre-hook writes all four.
COPY scripts/generate-telemetry-catalogs.mjs scripts/telemetry-route-catalog.mjs ./scripts/

COPY sdk/src ./sdk/src
COPY sdk/skills ./sdk/skills
COPY sdk/scripts ./sdk/scripts
RUN npm run build -w @mcpjam/sdk

COPY mcpjam-inspector/lib ./mcpjam-inspector/lib
RUN npm run build:lib -w @mcpjam/inspector

COPY mcpjam-inspector/server ./mcpjam-inspector/server
COPY mcpjam-inspector/scripts ./mcpjam-inspector/scripts
# This image enumerates the bundle steps instead of running `npm run build`, so
# every generated-and-gitignored module `build:server` imports has to be listed
# here by hand. `bundle:plugin-shim` emits the in-VM plugin shim as a TS const
# that `services/plugins/computer-stdio.ts` imports at top level: without it the
# server bundle does not resolve and the image fails to build.
# `bundle:codex-appserver-bridge` is the same story for the Codex app-server
# transport: its bridge and the MCP server Codex spawns are uploaded into a
# sandbox and executed there, so nothing in the import graph reaches them and
# `codex-appserver-bootstrap.ts` imports the generated const at top level.
# `bundle:local-harness-layer` likewise: the local runtime's Inspector layer
# (launcher + bridges) is a generated const `local/inspector-layer.ts` imports,
# even though a hosted server never runs a local harness.
RUN npm run bundle:chatgpt -w @mcpjam/inspector && \
    npm run bundle:mcp-apps -w @mcpjam/inspector && \
    npm run bundle:sandbox-proxies -w @mcpjam/inspector && \
    npm run bundle:plugin-shim -w @mcpjam/inspector && \
    npm run bundle:copilot-cli-bridge -w @mcpjam/inspector && \
    npm run bundle:codex-appserver-bridge -w @mcpjam/inspector && \
    npm run bundle:local-harness-layer -w @mcpjam/inspector

# `bundle:browser-harness` esbuilds `server/utils/browser-harness/host-page.ts`,
# which imports `@/components/chat-v2/thread/mcp-apps/host-app-bridge` from the
# client tree. It therefore has to run AFTER `mcpjam-inspector/client` is on
# disk; `build:server` consumes the generated harness bundle so it runs in the
# same step.
# chat-ui and widget-react are aliased to their SOURCE by client/vite.config.ts
# (and Tailwind scans the same source), so they must be on disk before
# `build:client` — but they are consumed from source, so neither needs a build.
COPY design-system ./design-system
COPY chat-ui ./chat-ui
COPY widget-react ./widget-react
COPY mcpjam-inspector/client ./mcpjam-inspector/client
COPY mcpjam-inspector/.env.production ./mcpjam-inspector/
# MCPJAM_BUILD_SURFACE is the Sentry `dist` this bundle reports and uploads
# under. Without it this bundle's events resolve against the npm or desktop
# artifacts, which share the same bare `release`. Railway keeps the `web`
# default; docker-release.yml passes `docker` so the Docker Hub image uses its
# own source maps instead of the hosted app's. See
# SENTRY_BUILD_SURFACES in shared/sentry-config.ts.
ARG MCPJAM_BUILD_SURFACE=web
# The server bakes in the same `dist`. `build:server` injects and verifies its
# debug IDs and, given Railway's SENTRY_AUTH_TOKEN, uploads its maps. Docker
# Hub runs the uploader in this same stage with a runtime-only credential.
RUN npm run bundle:browser-harness -w @mcpjam/inspector && \
    npm run build:server -w @mcpjam/inspector && \
    npm run build:production-traffic-migration -w @mcpjam/inspector

# Both releases inherit the verified server bytes; only this intermediate
# stage retains maps. They stay out of the published image and npm tarball.
FROM server-build AS build
RUN rm mcpjam-inspector/dist/server/*.map
# The Jamroom runner on main passes flag answers, not Vite switches. Only
# expose the boolean opt-in to the client, never the full map.
ARG RAILWAY_PROJECT_ID
ARG RAILWAY_ENVIRONMENT_NAME
ARG RAILWAY_SERVICE_NAME
ARG MCPJAM_FEATURE_FLAGS
RUN if [ -n "$VITE_STRIPE_PUBLISHABLE_KEY" ]; then export VITE_STRIPE_PUBLISHABLE_KEY; fi; \
    if [ "$VITE_MCPJAM_HOSTED_MODE" = true ] && [ "$VITE_ENVIRONMENT" = preview ] && \
       [ "$RAILWAY_PROJECT_ID" = d22e50d2-c900-42bd-b10a-8bb405cfbd59 ] && \
       node -e 'const room = /^jr-[a-z0-9][a-z0-9-]{1,29}-[0-9a-f]{8}$/; \
         const { RAILWAY_ENVIRONMENT_NAME, RAILWAY_SERVICE_NAME, MCPJAM_FEATURE_FLAGS } = process.env; \
         if (!room.test(RAILWAY_ENVIRONMENT_NAME) && !room.test(RAILWAY_SERVICE_NAME)) process.exit(1); \
         try { process.exitCode = JSON.parse(MCPJAM_FEATURE_FLAGS)?.["evals-preview"] === true ? 0 : 1; } \
         catch { process.exitCode = 1; }'; then \
        export VITE_MCPJAM_PRIVATE_EVAL_AUTHORING=true VITE_MCPJAM_EVAL_SOURCE_SESSION=true; \
    fi; \
    unset MCPJAM_FEATURE_FLAGS; \
    if [ -n "$VITE_MCPJAM_HOSTED_MODE" ]; then export VITE_MCPJAM_HOSTED_MODE; fi; \
    if [ -n "$VITE_ENVIRONMENT" ]; then export VITE_ENVIRONMENT; fi; \
    if [ -n "$VITE_MCPJAM_NONPROD_LOCKDOWN" ]; then export VITE_MCPJAM_NONPROD_LOCKDOWN; fi; \
    if [ -n "$VITE_MCPJAM_EMPLOYEE_EMAIL_DOMAINS" ]; then export VITE_MCPJAM_EMPLOYEE_EMAIL_DOMAINS; fi; \
    if [ -n "$VITE_WORKOS_API_HOSTNAME" ]; then export VITE_WORKOS_API_HOSTNAME; fi; \
    if [ -n "$VITE_CONVEX_URL" ]; then export VITE_CONVEX_URL; fi; \
    if [ -n "$VITE_WORKOS_CLIENT_ID" ]; then export VITE_WORKOS_CLIENT_ID; fi; \
    if [ -n "$VITE_MCPJAM_SANDBOX_ORIGIN" ]; then export VITE_MCPJAM_SANDBOX_ORIGIN; fi; \
    if [ -n "$VITE_MCPJAM_VIEW_MOUNT" ]; then export VITE_MCPJAM_VIEW_MOUNT; fi; \
    if [ -n "$VITE_MCPJAM_VIEW_SUBDOMAINS" ]; then export VITE_MCPJAM_VIEW_SUBDOMAINS; fi; \
    MCPJAM_BUILD_SURFACE="$MCPJAM_BUILD_SURFACE" npm run build:client -w @mcpjam/inspector

################################################################################
# Runtime image.
FROM base AS final

ENV NODE_ENV=production
ENV DOCKER_CONTAINER=true
# Shared, predictable browser location: the `playwright install` step below
# writes Chromium here, and the harness's chromium.executablePath() resolves
# against it at runtime. Both must point at the same directory.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

USER node
WORKDIR /usr/src/app/mcpjam-inspector

COPY package.json /usr/src/app/package.json
COPY evaluators/package.json /usr/src/app/evaluators/package.json
COPY sdk/package.json /usr/src/app/sdk/package.json
COPY cli/package.json /usr/src/app/cli/package.json
COPY mcpjam-inspector/package.json ./package.json

COPY --from=production-deps /usr/src/app/node_modules /usr/src/app/node_modules
# Workspace-local deps that can't hoist to root (e.g. @workos-inc/node@^10
# while @convex-dev/workos transitively pins @workos-inc/node@^7) land under
# mcpjam-inspector/node_modules and must be carried into the runtime image.
COPY --from=production-deps /usr/src/app/mcpjam-inspector/node_modules ./node_modules

# Bake in Chromium + its system libraries — the same command CI runs
# (test.yml) — so widget probes render at runtime instead of recording
# `browser_unavailable`. Runs as root because `--with-deps` apt-installs the
# shared libraries Chromium needs; installs the browser into
# PLAYWRIGHT_BROWSERS_PATH and makes it readable + executable by the
# unprivileged `node` user, then drops privileges back.
#
# Build-time egress required: cdn.playwright.dev (browser binary) and the
# Debian apt mirrors (--with-deps system libs). If the build environment
# blocks cdn.playwright.dev this step is where it fails — loudly, by design.
#
# Calls the CLI by path, not `npx playwright`: `playwright` and the dev-only
# `@playwright/test` both declare the `playwright` bin, so `npm ci` links
# `.bin/playwright` to the latter and the production-deps prune deletes that
# link along with it, leaving `npx` with "playwright: not found".
USER root
RUN node /usr/src/app/node_modules/playwright/cli.js install --with-deps chromium \
    && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH"

# Hosted MCPJam refuses STDIO servers and starts from `node`, so nothing in it
# runs npm. Self-hosted images keep npm: people start STDIO servers with npx.
ARG VITE_MCPJAM_HOSTED_MODE
RUN if [ "$VITE_MCPJAM_HOSTED_MODE" = true ]; then \
      rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx; \
    fi
USER node

# Keep frequently changing application artifacts after the browser layer so
# source changes can reuse the expensive Chromium and system-library install.
COPY --from=build /usr/src/app/mcpjam-inspector/bin ./bin
COPY --from=build /usr/src/app/mcpjam-inspector/dist ./dist
COPY --from=build /usr/src/app/mcpjam-inspector/.env.production ./.env.production
COPY --from=build /usr/src/app/evaluators/dist /usr/src/app/evaluators/dist
COPY --from=build /usr/src/app/sdk/dist /usr/src/app/sdk/dist

EXPOSE 6274

# The launcher is the container's main process rather than `npm start`: npm
# runs scripts under `sh -c`, and that shell dies on the platform's SIGTERM
# without passing it on, so npm exits and the server is SIGKILLed with it
# instead of shutting down gracefully. NODE_ENV is set above.
ENTRYPOINT ["node", "bin/start.js"]
