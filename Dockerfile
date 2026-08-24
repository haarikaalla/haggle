# ─── Haggle production image ──────────────────────────────────────────
FROM node:20-alpine

# Non-root for safety
RUN addgroup -S haggle && adduser -S haggle -G haggle

WORKDIR /app

# Install production deps first (better layer caching)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# App source
COPY . .

# Writable data dir for the embedded store
RUN mkdir -p /app/data && chown -R haggle:haggle /app
USER haggle

ENV NODE_ENV=production \
    PORT=4000

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:'+(process.env.PORT||4000)+'/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "src/server.js"]
