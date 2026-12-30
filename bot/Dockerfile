ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /srv/tibo
RUN mkdir -p /var/lib/tibo && chown node:node /var/lib/tibo && chmod 700 /var/lib/tibo
COPY *.mjs SOUL.md defaults.json help.json ./
USER node
ENV NODE_ENV=production TIBO_DATA=/var/lib/tibo
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node", "cli.mjs", "health"]
CMD ["node","main.mjs"]
