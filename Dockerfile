ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /srv/duckytwister/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && \
    node -e "require('sharp'); require('ws')" && \
    npm cache clean --force && mkdir -p /var/lib/duckytwister && chown node:node /var/lib/duckytwister
COPY server/*.js server/schema.sql ./
COPY dist/ ../dist/
USER node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=47831 DATA_DIR=/var/lib/duckytwister
EXPOSE 47831
HEALTHCHECK --interval=30s --timeout=5s --start-period=6s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:47831/api/health').then(r=>r.json()).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","main.js"]
