FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node index.html display.css display.mjs protocol.mjs pwa.mjs tv-sw.js tv-offline.html tv.webmanifest tv-icon-192.png tv-icon-512.png ./
COPY --chown=node:node gateway/server.mjs gateway/device-session.mjs ./gateway/
USER node
EXPOSE 8080
CMD ["node","gateway/server.mjs"]
