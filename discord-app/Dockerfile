FROM node:24-alpine
# npm 11.21.3 includes patched tar and ip-address versions. Keep the explicit
# brace-expansion and undici overlays at their patched versions found in that
# release. The guard rejects a newer base npm so the pin cannot silently
# downgrade it; re-evaluate these versions when it fires.
RUN node -e 'const d="/usr/local/lib/node_modules/npm",v=require(d+"/package.json").version;if(require(d+"/node_modules/semver").gt(v,"11.21.3")){console.error("base npm "+v+" is newer than the npm@11.21.3 pin: re-evaluate the npm pin and the brace-expansion/undici overlays");process.exit(1)}' \
  && npm install -g npm@11.21.3 --no-audit --no-fund \
  && cd /tmp \
  && npm pack brace-expansion@5.0.12 undici@6.29.1 --loglevel=error \
  && tar -xzf brace-expansion-5.0.12.tgz \
  && rm -rf /usr/local/lib/node_modules/npm/node_modules/brace-expansion \
  && mv package /usr/local/lib/node_modules/npm/node_modules/brace-expansion \
  && tar -xzf undici-6.29.1.tgz \
  && rm -rf /usr/local/lib/node_modules/npm/node_modules/undici \
  && mv package /usr/local/lib/node_modules/npm/node_modules/undici \
  && rm /tmp/brace-expansion-5.0.12.tgz /tmp/undici-6.29.1.tgz \
  && npm cache clean --force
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
COPY python/package.json ./python/package.json

RUN npm ci --legacy-peer-deps --workspace @mcpjam/discord-app --include-workspace-root --omit=dev
COPY surface-core surface-core
COPY discord-app discord-app
CMD ["npm", "start", "--workspace", "@mcpjam/discord-app"]
