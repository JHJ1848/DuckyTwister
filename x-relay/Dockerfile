ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /srv/x-relay
RUN mkdir -p /var/lib/x-relay && chown node:node /var/lib/x-relay && chmod 700 /var/lib/x-relay
COPY index.mjs ./
USER node
ENTRYPOINT ["node","index.mjs"]
