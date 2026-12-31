FROM node:24-alpine
# node:24-alpine is a floating tag. Since Node 24.23.0 it ships npm 11.21.3,
# whose bundled copies have caught up: the tar and ip-address fixes the old
# npm@11.21.0 pin was for, plus brace-expansion 5.0.12 and undici 6.29.1 (the
# old overlays installed 5.0.12 and 6.29.0). So this image no longer pins npm
# or overlays anything; mcpjam-inspector/Dockerfile still does, because its
# NODE_VERSION pin ships an older npm. The check fails the build if the tag
# ever resolves to an npm older than 11.21.2, the first with those copies.
RUN node -e 'const d="/usr/local/lib/node_modules/npm",v=require(d+"/package.json").version;if(require(d+"/node_modules/semver").lt(v,"11.21.2")){console.error("base npm "+v+" is older than 11.21.2, the first npm that bundles patched brace-expansion and undici: pin a newer npm in this step");process.exit(1)}'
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
CMD ["npm", "start", "--workspace", "@mcpjam/discord-app"]
