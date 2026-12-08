FROM node:20-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
# Folder data pengguna (PIN). Di Coolify, pasang Persistent Storage ke /app/data agar tidak hilang saat deploy ulang.
RUN mkdir -p /app/data && chown node:node /app/data
ENV NODE_ENV=production PORT=3000 DATA_DIR=/app/data
EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.js"]
