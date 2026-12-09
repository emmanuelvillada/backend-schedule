# Despliegue a producción (MVP)

Arquitectura:

```
Navegador ──► Vercel (frontend, agendayacol.com) ──/api/*──► Railway (backend NestJS) ──► Supabase (Postgres)
                                                                 ▲
                     MercadoPago / Meta (webhooks) ──────────────┘  (directo al dominio de Railway)
```

- **Backend:** el servicio de Railway está conectado al repo y despliega cada push a `master`,
  pero con *Wait for CI* espera a que pase `.github/workflows/ci.yml` (lint, tests, e2e, build) en ese
  commit. Luego construye con el `Dockerfile` → `prisma migrate deploy` (*pre-deploy command*) →
  healthcheck `/api` → cambia el tráfico. La configuración de build/deploy está versionada en
  [`railway.json`](../railway.json).
- **Frontend:** Vercel despliega solo desde GitHub (cada push a `master` = producción, cada PR = preview).
- **Cookies:** el frontend reenvía `/api/*` al backend (`BACKEND_URL` en `next.config.mjs`), así la
  cookie de sesión es del dominio del frontend y funciona en Safari/iPhone.

---

## 1. Railway (una sola vez)

1. railway.com → *New Project* → *Deploy from GitHub repo* → elige `backend-schedule`.
2. En el servicio → **Settings → Source:**
   - *Branch* = `master`.
   - Activa **Wait for CI**: Railway espera a que el workflow de CI de GitHub pase en el commit y,
     si falla, no lo despliega.
3. En el servicio → **Variables** (usa *Raw Editor* para pegarlas de una vez):

   ```env
   NODE_ENV=production
   PORT=8080
   DATABASE_URL=postgresql://...:6543/postgres?pgbouncer=true   # pooler de Supabase
   DIRECT_URL=postgresql://...:5432/postgres                    # directa, la usan las migraciones
   JWT_SECRET=<openssl rand -hex 32>
   RESEND_API_KEY=re_...
   MAIL_FROM=AgendaYa <noreply@agendayacol.com>
   FRONTEND_URL=https://agendayacol.com
   TRUST_PROXY_HOPS=2
   REMINDER_HOURS_BEFORE=24
   # opcionales: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GOOGLE_*, WHATSAPP_*, MERCADOPAGO_*
   ```

   - `DIRECT_URL` es obligatoria: el *pre-deploy command* corre `prisma migrate deploy`, que no
     funciona a través del pooler (pgbouncer). Sin ella el despliegue falla y sigue la versión anterior.
   - `TRUST_PROXY_HOPS=2`: las peticiones pasan por Vercel y luego por el proxy de Railway.
4. **Settings → Networking:**
   - *Generate Domain* (te da `https://<algo>.up.railway.app`), o *Custom Domain* con
     `api.agendayacol.com` (Railway te indica el registro CNAME a crear en tu DNS).
   - En ambos casos el **target port** es `8080` (el mismo que `PORT`).
5. **Settings → Deploy:** deja **desactivado** *Serverless / App Sleeping*. El cron de
   recordatorios vive dentro de la app: si Railway la duerme sin tráfico, los recordatorios no salen.

Lo que Railway toma de [`railway.json`](../railway.json) (no hace falta configurarlo en el panel; si lo
cambias allí, el archivo manda en el siguiente despliegue): builder `Dockerfile`, *pre-deploy command*
con las migraciones, healthcheck en `/api` y reinicio automático si el proceso se cae.

## 2. GitHub (repo del backend)

No hace falta configurar secrets: el CI no necesita credenciales y Railway lee el repo por su
integración con GitHub. Si quedaron secrets/variables de GCP (`GCP_*`, `DATABASE_DIRECT_URL`,
`CLOUD_RUN_SERVICE`) o un environment `production`, puedes borrarlos.

Recomendado: **Settings → Branches → regla para `master`** que exija PR y que el check de CI pase,
para que nada llegue a `master` (y por tanto a producción) sin revisar.

Flujo de trabajo: trabajas en `develop` (corre CI), abres PR a `master` (corre CI) y al hacer merge
Railway despliega cuando el CI de `master` pasa. Para redesplegar a mano: *Railway → servicio →
Deployments → ⋮ → Redeploy*.

## 3. Vercel (frontend)

1. vercel.com → *Add New Project* → importa `schedule-platform-frontend` (detecta Next.js y pnpm).
2. *Settings → Environment Variables* (Production):
   - `BACKEND_URL` = URL pública del backend en Railway (`https://api.agendayacol.com`)
   - **No** definas `NEXT_PUBLIC_API_URL` (así el frontend usa `/api` del mismo dominio).
3. *Settings → Git → Production Branch* = `master`.

4. *Settings → Domains* → agrega `agendayacol.com` (y `www`) y crea en tu DNS los registros que indique Vercel.

Después vuelve a Railway y confirma que `FRONTEND_URL` es el dominio real del frontend.

## 4. Integraciones externas

- **Google OAuth:** `GOOGLE_CALLBACK_URL=https://agendayacol.com/api/auth/google/callback` (el dominio
  del **frontend**, para que la cookie quede ahí). Agrega esa URL en Google Cloud Console → Credenciales.
- **MercadoPago y WhatsApp:** sus webhooks apuntan directo al backend en Railway
  (`https://api.agendayacol.com/api/payments/webhook`, `https://api.agendayacol.com/api/whatsapp/webhook`).

## 5. Migraciones

- Corren solas en cada deploy (`preDeployCommand` de `railway.json`), dentro de la imagen nueva y
  **antes** de cambiar el tráfico. Si fallan, el despliegue se cancela y sigue la versión anterior.
- Regla: una migración debe funcionar con la versión anterior del código (agregar columnas o tablas
  sí; borrar o renombrar, en dos despliegues).
- **Excepción, una sola vez:** `20261128120000_appointments_real_utc` corrige datos y debe coincidir con
  el código nuevo. Haz ese primer despliegue de noche, cuando nadie reserve, y respalda antes la tabla
  `Appointment`.

## 6. Rollback

Railway guarda cada despliegue: *servicio → Deployments → el anterior → ⋮ → Redeploy*. Vuelve a
poner esa versión del código (sin re-ejecutar el CI).

Las migraciones no se revierten solas; por eso la regla de compatibilidad del punto 5.
