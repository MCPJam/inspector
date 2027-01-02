FROM node:24-alpine
# Patches newer than the node:24-alpine image. These are minimum versions: if
# the repository no longer has them or newer, the build fails. Raise them when
# the Container Scan reports a newer fix, which also renews Railway's cached
# layer.
RUN apk add --no-cache \
    "busybox>=1.38.0-r12" \
    "busybox-binsh>=1.38.0-r12" \
    "ssl_client>=1.38.0-r12"

WORKDIR /app
COPY package.json package-lock.json ./
COPY sdk/package.json sdk/
COPY cli/package.json cli/
COPY mcpjam-inspector/package.json mcpjam-inspector/
COPY design-system/package.json design-system/
COPY chat-ui/package.json chat-ui/
COPY widget-react/package.json widget-react/
COPY soundcheck/package.json soundcheck/
COPY mcp/package.json mcp/
# Every workspace's manifest, not just this app's: `npm ci` validates the whole
# lockfile graph even when installing a subset, so a missing sibling fails the
# build.
COPY slack-app/package.json slack-app/
COPY surface-core/package.json surface-core/
COPY discord-app/package.json discord-app/
COPY evaluators/package.json ./evaluators/package.json
COPY vitest/package.json ./vitest/package.json
COPY testing/package.json ./testing/package.json
COPY python/package.json ./python/package.json

RUN npm ci --legacy-peer-deps --workspace @mcpjam/discord-app --include-workspace-root --omit=dev
COPY surface-core surface-core
COPY discord-app discord-app

# The bot runs on node alone. npm bundles packages with open security fixes, so
# it stops here and the process starts without it.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# The same script and directory as this workspace's `npm start`.
WORKDIR /app/discord-app
CMD ["node", "app.js"]
