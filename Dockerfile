# syntax=docker/dockerfile:1
#
# SHARED FILE (pocketbase-base): apps rarely need to change it; if they do,
# expect a merge conflict on upstream merges.
#
# The application image: unmodified PocketBase binary + built frontend + hooks +
# migrations. The host supplies only a ./data directory (pb_data + app.env).
#
#   build:    docker build -t <name> .
#   publish:  docker tag <name> <registry>/<name> && docker push <registry>/<name>
#   run:            docker compose up -d  with ./data mounted at /pb_data

# The PocketBase binary is copied unmodified from the pinned image (version AND
# digest). The values must equal pocketbase.version (the single pin; a test
# checks). Bump both together, deliberately, and rerun the tests.
ARG PB_VERSION=0.43.1
ARG PB_IMAGE_DIGEST=sha256:b3e964867b4a3656095548157157cc0df4b2cf07b691a869b2b19fe0f3baadc7
FROM ghcr.io/muchobien/pocketbase:${PB_VERSION}@${PB_IMAGE_DIGEST} AS pocketbase

# --- frontend -----------------------------------------------------------------
# Every base is pinned by digest (Dependabot proposes bumps): the builder stage
# does not ship, but a floating tag makes builds unreproducible.
# node:24 is the current Active LTS (Krypton); it moves to LTS 26 (Lithium) on
# purpose, not by a Dependabot PR, when CI (setup-node, node --test) moves too.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS frontend
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund --loglevel=error
COPY frontend/ ./
ARG PB_VERSION
ENV PB_BUILD_TARGET=$PB_VERSION
# Time zone for displayed dates; keep in step with the runtime TZ below.
ARG VITE_TIMEZONE=Australia/Perth
ENV VITE_TIMEZONE=$VITE_TIMEZONE
RUN npm run build && ./node_modules/.bin/tsc -p vendor/fflate/tsconfig.json

# --- runtime ------------------------------------------------------------------
# A supported Alpine release, digest-pinned like the bases above.
FROM alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc

# Upgrade base packages first: a pinned digest freezes that day's patch level,
# and Alpine security fixes land between releases.
RUN apk upgrade --no-cache \
 && apk add --no-cache ca-certificates curl tzdata su-exec \
 && addgroup -g 1000 -S pocketbase \
 && adduser -u 1000 -S -G pocketbase -H -h /pb_data pocketbase

COPY --from=pocketbase /usr/local/bin/pocketbase /usr/local/bin/pocketbase
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# App code — read-only in the image. Schema changes ship as migrations by
# rebuilding, never by editing the running container.
COPY pb_hooks/ /pb_hooks/
COPY --from=frontend /src/vendor/fflate/.archive-build/ /pb_hooks/vendor/fflate/
COPY frontend/vendor/fflate/LICENSE /pb_hooks/vendor/fflate/LICENSE
COPY pb_migrations/ /pb_migrations/
COPY --from=frontend /src/dist/ /pb_public/

ENV PB_DIR=/pb_data \
    PUID=1000 \
    PGID=1000 \
    TZ=Australia/Perth

# /pb_data is the only persistence point. Deliberately no VOLUME instruction:
# an anonymous volume there would shadow the host bind mount.
EXPOSE 8090
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
