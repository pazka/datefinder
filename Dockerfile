# syntax=docker/dockerfile:1
# datefinder: find a date with a group. Node stdlib server + node:sqlite, plain front-end, no dependency.
# Box contract rules 1-4, 12, 13: distroless, uid 10001, read-only rootfs, state only in /data, base images
# pinned by digest, patched Node 26 LTS.

FROM node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build
WORKDIR /src
COPY package.json ./
COPY server ./server
COPY web ./web
COPY scripts ./scripts
COPY test ./test
# the whole test suite runs on the Node that ships; then brotli/gzip twins of the front-end
RUN node --test "test/*.test.js" && node scripts/precompress.mjs /src/web \
 && mkdir -p /out/data && chown 10001:10001 /out/data && chmod 700 /out/data

FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:a84242e747fbb5aaaa0180c273b6f7130ca34b3300082192ef58eea96089eb3c
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="datefinder" \
      org.opencontainers.image.description="Find a date with a group: everyone paints when they are free" \
      org.opencontainers.image.source="https://github.com/pazka/datefinder" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
ENV NODE_ENV=production APP_VERSION=${VERSION} APP_DATA_DIR=/data APP_STATIC_DIR=/app/web
COPY --from=build /src/package.json /app/package.json
COPY --from=build /src/server /app/server
COPY --from=build /src/web /app/web
# a new named volume takes this directory's owner: the app (10001) can write its database there
COPY --from=build --chown=10001:10001 /out/data /data
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "/app/server/healthcheck.js"]
# Node permission model: read /app, read and write /data (the database), use the network; nothing else
# (no child processes, no workers, no native addons). The distroless entrypoint is /nodejs/bin/node.
CMD ["--permission", "--allow-fs-read=/app/", "--allow-fs-read=/data/", "--allow-fs-write=/data/", "--allow-net", \
     "--disable-warning=ExperimentalWarning", "/app/server/main.js"]
