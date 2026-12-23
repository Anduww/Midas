FROM node:22-alpine

ENV NODE_ENV=production TZ=America/Santiago
WORKDIR /app

# Dependencias primero (mejor uso de caché de Docker)
COPY backend/package.json backend/package-lock.json backend/
RUN cd backend && npm ci --omit=dev

# Código: el backend sirve también el frontend (un solo puerto)
COPY backend/ backend/
COPY frontend/ frontend/

WORKDIR /app/backend
EXPOSE 3000
USER node
CMD ["node", "app.js"]
