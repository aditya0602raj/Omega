# Public Omega CLI/TUI image. The hosted product's server images are not built from this repository.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
# tsc of packages/cli exceeds Node's default heap (~2 GB) and dies with "JavaScript heap out of memory".
# An ARG, so the larger heap applies to this build stage's RUN steps only, never to the runtime image.
ARG NODE_OPTIONS=--max-old-space-size=6144
# Shared install-and-build layer with docker/agent-server.Dockerfile and docker/studio.Dockerfile so BuildKit
# builds the workspace once across all three images.
RUN pnpm install --frozen-lockfile \
 && pnpm --filter "@omega/cli..." build
# Bundle the standalone CLI so the runtime image ships only the self-contained bundle (no monorepo node_modules).
RUN pnpm --filter "@omega/cli" bundle \
 && mkdir -p /runtime \
 && cp -a packages/cli/dist-bundle/. /runtime/ \
 && chmod -R a+rX,go-w /runtime

FROM node:22-bookworm-slim AS runtime
# OCI image metadata. A release build overrides version, revision and created with `--label`.
ARG OMEGA_VERSION=1.0.1
LABEL org.opencontainers.image.title="omega-cli" \
      org.opencontainers.image.description="Omega CLI/TUI: terminal-first agent framework, run as the unprivileged node user" \
      org.opencontainers.image.source="https://github.com/future-agi/omega" \
      org.opencontainers.image.url="https://github.com/future-agi/omega" \
      org.opencontainers.image.vendor="Future AGI" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.version="${OMEGA_VERSION}"
# /app and the tree in it are owned by, and run as, the image's unprivileged `node` user (uid 1000),
# not root, so state written from the default working directory (/app/.omega) can be created.
RUN mkdir -p /app && chown node:node /app
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /runtime ./
USER node
# An absolute path with `--`, so `-w` can set any working directory and Node never intercepts CLI flags such as `--env-file`.
ENTRYPOINT ["node", "--", "/app/omega-launch.cjs"]
CMD ["help"]
