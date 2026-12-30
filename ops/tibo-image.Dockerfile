# Offline update over an already verified, locally loaded Tibo runtime.
FROM duckytwister-tibo:0.6.0
WORKDIR /srv/tibo
COPY *.mjs SOUL.md defaults.json help.json ./
USER node
