# syntax=docker/dockerfile:1

# ---- Builder ----
FROM node:22-bookworm-slim AS builder
WORKDIR /app

# bcrypt compila un addon nativo en el install; python3/make/g++ lo habilitan
# si npm no encuentra un binario prebuilt para esta imagen.
# openssl: Prisma lo usa para elegir su motor (sin él descarga uno que no
# corre en Debian bookworm y la app falla al conectarse a la base).
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ openssl \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

RUN npx prisma generate --schema=src/prisma/schema.prisma
RUN npm run build

# Deja node_modules listo para producción sin volver a instalar
RUN npm prune --omit=dev

# ---- Runtime ----
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/src/prisma ./src/prisma
COPY package.json ./

# La plataforma (Railway) inyecta PORT; en producción se fija PORT=8080
# y el dominio apunta a ese puerto (docs/despliegue.md).
EXPOSE 8080

USER node
CMD ["node", "dist/main"]
