FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# The token reads the packages nest-platform, outbox and contracts. It is there for this one command and in no layer.
RUN --mount=type=secret,id=npm_token,required=true NODE_AUTH_TOKEN="$(cat /run/secrets/npm_token)" npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src src
RUN npm run build && npm prune --omit=dev

# One-shot job: `docker build --target migrate`. Runs as <svc>_migrate before the service starts.
FROM amacneil/dbmate:2.39.0@sha256:cf738768465232029c7f74bf0512f8e7d3a50e074ee59dcdc36843b5916b46a4 AS migrate
COPY --from=build /app/node_modules/@chienhalan5000-ecm/outbox/migrate.sh /outbox/
COPY --from=build /app/node_modules/@chienhalan5000-ecm/outbox/migrations /outbox/migrations
COPY db/migrations /db/migrations
USER 10001:10001
ENTRYPOINT ["sh", "-ec", "DATABASE_URL=$(cat \"$DATABASE_URL_FILE\"); export DATABASE_URL; sh /outbox/migrate.sh; exec dbmate --no-dump-schema --migration-lock --migrations-dir /db/migrations migrate --strict"]

# Node.js without shell and package manager.
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/package.json package.json
COPY --from=build /app/dist dist
USER 10001:10001
ENV NODE_ENV=production
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --start-interval=1s \
  CMD ["/nodejs/bin/node", "-e", "require('http').get('http://127.0.0.1:8080/healthz', (r) => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"]
# Without the percentage the heap may grow past the memory limit of the container, which then kills the process.
CMD ["--max-old-space-size-percentage=60", "--enable-source-maps", "dist/main.js"]
