#!/usr/bin/env bash
# Levanta el entorno local completo con un solo comando:
#   1. Postgres en un contenedor (Docker o Podman) — NUNCA la base de producción
#   2. Migraciones + datos de prueba
#   3. Backend (nest --watch) en :3000 y frontend (next dev) en :3001
#
# Uso:
#   npm run dev            # levanta todo (Ctrl+C para parar)
#   npm run dev -- reset      # borra la base local y empieza de cero
#   npm run dev -- reinstall  # reinstala las dependencias del frontend
#
# Variables opcionales:
#   FRONTEND_DIR   ruta al repo del frontend (default: ../schedule-platform-frontend)
#   CONTAINER_CLI  docker | podman (default: el que esté instalado)
#   DB_PORT        puerto local de Postgres (default: 5433)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FRONTEND_DIR="${FRONTEND_DIR:-$ROOT/../schedule-platform-frontend}"
CLI="${CONTAINER_CLI:-$(command -v docker || command -v podman || true)}"
DB_PORT="${DB_PORT:-5433}"
DB_CONTAINER="schedule-dev-db"
DB_VOLUME="schedule-dev-db-data"

log() { printf '\033[1;36m[dev]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[dev]\033[0m %s\n' "$*" >&2; exit 1; }

[ -n "$CLI" ] || die "Necesitas Docker o Podman para la base de datos local."
[ -d "$FRONTEND_DIR" ] || die "No encuentro el frontend en $FRONTEND_DIR (usa FRONTEND_DIR=...)."

# ── 0. reset opcional ─────────────────────────────────────────────────
if [ "${1:-}" = "reset" ]; then
  log "Borrando la base local..."
  "$CLI" rm -f "$DB_CONTAINER" >/dev/null 2>&1 || true
  "$CLI" volume rm "$DB_VOLUME" >/dev/null 2>&1 || true
fi

# ── 1. Postgres ───────────────────────────────────────────────────────
if "$CLI" ps -a --format '{{.Names}}' | grep -qx "$DB_CONTAINER"; then
  "$CLI" start "$DB_CONTAINER" >/dev/null
else
  log "Creando Postgres local en el puerto $DB_PORT..."
  "$CLI" run -d --name "$DB_CONTAINER" \
    -e POSTGRES_USER=schedule -e POSTGRES_PASSWORD=schedule -e POSTGRES_DB=schedule \
    -p "$DB_PORT:5432" -v "$DB_VOLUME:/var/lib/postgresql/data" \
    docker.io/library/postgres:16-alpine >/dev/null
fi

log "Esperando a Postgres..."
for _ in $(seq 1 30); do
  "$CLI" exec "$DB_CONTAINER" pg_isready -U schedule -d schedule >/dev/null 2>&1 && break
  sleep 1
done
"$CLI" exec "$DB_CONTAINER" pg_isready -U schedule -d schedule >/dev/null 2>&1 \
  || die "Postgres no respondió a tiempo."

# ── 2. Variables de entorno locales ───────────────────────────────────
# Las variables exportadas aquí tienen prioridad sobre tu .env (dotenv y
# ConfigModule no sobrescriben las que ya existen), así que la base, el
# correo y WhatsApp apuntan a cosas locales aunque tu .env sea de producción.
DB_URL="postgresql://schedule:schedule@localhost:$DB_PORT/schedule?sslmode=disable"
export DATABASE_URL="$DB_URL" DIRECT_URL="$DB_URL"
export NODE_ENV=development PORT=3000
export FRONTEND_URL="http://localhost:3001"
export JWT_SECRET="${DEV_JWT_SECRET:-dev-local-secret}"
export MAIL_TRANSPORT=log RESEND_API_KEY="re_dev_dummy" MAIL_FROM="AgendaYa <dev@localhost>"
export WHATSAPP_TOKEN="" WHATSAPP_PHONE_NUMBER_ID=""   # nunca mandar WhatsApp reales
export NEXT_PUBLIC_API_URL="http://localhost:3000"

# ── 3. Migraciones y datos de prueba ──────────────────────────────────
cd "$ROOT"
[ -d node_modules ] || { log "Instalando dependencias del backend..."; npm install; }
log "Aplicando migraciones..."
npx prisma migrate deploy >/dev/null
npx prisma generate >/dev/null
log "Cargando datos de prueba..."
npm run --silent db:seed

# ── 4. Dependencias del frontend ──────────────────────────────────────
# Pensado para repos en un disco NTFS (partición de Windows):
# - node-linker=hoisted: layout plano, sin symlinks (las junctions de Windows
#   se ven como carpetas vacías en Linux).
# - store propio en $HOME + import por copia: el store que Windows dejó en la
#   raíz del disco puede tener archivos comprimidos por Windows que Linux lee
#   como basura ("Could not parse module ...").
PNPM_FLAGS=(--config.node-linker=hoisted --config.package-import-method=copy
  --store-dir "${PNPM_STORE_DIR:-$HOME/.local/share/pnpm/store}")
if [ ! -f "$FRONTEND_DIR/node_modules/next/package.json" ] || [ "${1:-}" = "reinstall" ]; then
  log "Instalando dependencias del frontend (pnpm, puede tardar unos minutos)..."
  rm -rf "$FRONTEND_DIR/node_modules" # estaba incompleto o roto
  (cd "$FRONTEND_DIR" && npx --yes pnpm@9 install "${PNPM_FLAGS[@]}")
fi

# ── 5. Backend + frontend en paralelo ─────────────────────────────────
trap 'echo; log "Deteniendo..."; kill 0 2>/dev/null' INT TERM EXIT

(npm run start:dev 2>&1 | sed -u 's/^/[back]  /') &
(cd "$FRONTEND_DIR" && npx next dev -p 3001 2>&1 | sed -u 's/^/[front] /') &

log "Frontend: http://localhost:3001   API: http://localhost:3000/api   Swagger: http://localhost:3000/docs"
log "Los correos se imprimen en la consola ([MAIL_TRANSPORT=log]). Ctrl+C para parar."
wait
