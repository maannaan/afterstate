FROM node:22-bookworm-slim

WORKDIR /app
RUN npm install -g pnpm@12.23.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build && mkdir -p /data && chown node:node /data

ENV NODE_ENV=production \
    PORT=8080 \
    AFTERSTATE_DATA_DIR=/data \
    AFTERSTATE_TRUST_PROXY=1
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "deploy/server.mjs"]
