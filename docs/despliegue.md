# Despliegue a producción (MVP)

Arquitectura:

```
Navegador ──► Vercel (frontend Next.js) ──/api/*──► Cloud Run (backend NestJS) ──► Supabase (Postgres)
                                                       ▲
                     MercadoPago / Meta (webhooks) ────┘  (directo a run.app)
```

- **Backend:** cada push a `master` ejecuta `.github/workflows/deploy.yml`:
  CI (lint, tests, e2e, build) → imagen Docker → `prisma migrate deploy` → `gcloud run deploy` → smoke test.
- **Frontend:** Vercel despliega solo desde GitHub (cada push a `master` = producción, cada PR = preview).
- **Cookies:** el frontend reenvía `/api/*` al backend (`BACKEND_URL` en `next.config.mjs`), así la
  cookie de sesión es del dominio del frontend y funciona en Safari/iPhone.

---

## 1. Google Cloud (una sola vez)

Reemplaza los valores y corre esto en tu terminal (con `gcloud` instalado y logueado):

```bash
PROJECT_ID=tu-proyecto
REGION=us-east1            # o southamerica-east1 (São Paulo), más cerca de Colombia
SERVICE=schedule-backend
REPO=schedule
GITHUB_REPO=emmanuelvillada/backend-schedule

gcloud config set project $PROJECT_ID
gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  iamcredentials.googleapis.com secretmanager.googleapis.com

# Repositorio de imágenes
gcloud artifacts repositories create $REPO --repository-format=docker --location=$REGION

# Cuenta de servicio que usa GitHub Actions para desplegar
gcloud iam service-accounts create github-deployer
SA=github-deployer@$PROJECT_ID.iam.gserviceaccount.com
for ROLE in roles/run.admin roles/artifactregistry.writer roles/iam.serviceAccountUser; do
  gcloud projects add-iam-policy-binding $PROJECT_ID --member=serviceAccount:$SA --role=$ROLE
done

# Workload Identity Federation: GitHub se autentica sin llaves JSON
gcloud iam workload-identity-pools create github --location=global
gcloud iam workload-identity-pools providers create-oidc github \
  --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
  --attribute-condition="assertion.repository=='$GITHUB_REPO'"
POOL=$(gcloud iam workload-identity-pools describe github --location=global --format='value(name)')
gcloud iam service-accounts add-iam-policy-binding $SA \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL/attribute.repository/$GITHUB_REPO"

# Este valor va al secret GCP_WORKLOAD_IDENTITY_PROVIDER:
gcloud iam workload-identity-pools providers describe github \
  --location=global --workload-identity-pool=github --format='value(name)'
```

### Secrets de la app en Secret Manager

```bash
printf '%s' 'postgresql://...:6543/postgres?pgbouncer=true' | gcloud secrets create DATABASE_URL --data-file=-
printf '%s' "$(openssl rand -hex 32)" | gcloud secrets create JWT_SECRET --data-file=-
printf '%s' 're_...' | gcloud secrets create RESEND_API_KEY --data-file=-
# opcionales: MERCADOPAGO_ACCESS_TOKEN, MERCADOPAGO_WEBHOOK_SECRET, WHATSAPP_TOKEN,
#             WHATSAPP_APP_SECRET, SUPABASE_SERVICE_ROLE_KEY, GOOGLE_CLIENT_SECRET

# La cuenta con la que corre Cloud Run debe poder leerlos
PROJECT_NUMBER=$(gcloud projects describe $PROJECT_ID --format='value(projectNumber)')
gcloud projects add-iam-policy-binding $PROJECT_ID \
  --member=serviceAccount:$PROJECT_NUMBER-compute@developer.gserviceaccount.com \
  --role=roles/secretmanager.secretAccessor
```

### Primer despliegue (a mano, una vez)

El workflow solo cambia la imagen; la configuración se define aquí y se conserva:

```bash
gcloud builds submit --tag $REGION-docker.pkg.dev/$PROJECT_ID/$REPO/backend:inicial .
gcloud run deploy $SERVICE \
  --image $REGION-docker.pkg.dev/$PROJECT_ID/$REPO/backend:inicial \
  --region $REGION --allow-unauthenticated \
  --min-instances=1 --no-cpu-throttling \
  --set-secrets=DATABASE_URL=DATABASE_URL:latest,JWT_SECRET=JWT_SECRET:latest,RESEND_API_KEY=RESEND_API_KEY:latest \
  --set-env-vars='^@^NODE_ENV=production@MAIL_FROM=Schedule <noreply@tudominio.com>@FRONTEND_URL=https://tu-app.vercel.app@TRUST_PROXY_HOPS=2@REMINDER_HOURS_BEFORE=24'
```

- `--min-instances=1 --no-cpu-throttling`: el cron de recordatorios vive dentro de la app. Con 0
  instancias Cloud Run la apaga sin tráfico, y sin `--no-cpu-throttling` le quita la CPU entre
  peticiones; en ambos casos los recordatorios no salen. Es el mayor costo fijo del MVP (una
  instancia pequeña siempre encendida); bájalo con `--cpu=1 --memory=512Mi`.
- `TRUST_PROXY_HOPS=2`: las peticiones pasan por Vercel y luego por Cloud Run.

## 2. GitHub (repo del backend)

**Settings → Environments → New environment → `production`.** Opcional: activa *Required reviewers*
para aprobar cada despliegue con un clic.

En ese environment:

| Tipo     | Nombre                           | Valor                                                     |
|----------|----------------------------------|-----------------------------------------------------------|
| Variable | `GCP_PROJECT_ID`                 | `tu-proyecto`                                             |
| Variable | `GCP_REGION`                     | `us-east1`                                                |
| Variable | `GCP_ARTIFACT_REPO`              | `schedule`                                                |
| Variable | `CLOUD_RUN_SERVICE`              | `schedule-backend`                                        |
| Secret   | `GCP_WORKLOAD_IDENTITY_PROVIDER` | salida del último comando de WIF                          |
| Secret   | `GCP_DEPLOY_SERVICE_ACCOUNT`     | `github-deployer@tu-proyecto.iam.gserviceaccount.com`     |
| Secret   | `DATABASE_DIRECT_URL`            | URL directa de Supabase (puerto **5432**, para migrar)    |

Flujo de trabajo: trabajas en `develop` (corre CI), abres PR a `master` (corre CI) y al hacer merge se despliega.

## 3. Vercel (frontend)

1. vercel.com → *Add New Project* → importa `schedule-platform-frontend` (detecta Next.js y pnpm).
2. *Settings → Environment Variables* (Production):
   - `BACKEND_URL` = URL de Cloud Run (`https://schedule-backend-xxxx.a.run.app`)
   - **No** definas `NEXT_PUBLIC_API_URL` (así el frontend usa `/api` del mismo dominio).
3. *Settings → Git → Production Branch* = `master`.

Después vuelve a Cloud Run y pon en `FRONTEND_URL` la URL real de Vercel.

## 4. Integraciones externas

- **Google OAuth:** `GOOGLE_CALLBACK_URL=https://tu-app.vercel.app/api/auth/google/callback` (el dominio
  del **frontend**, para que la cookie quede ahí). Agrega esa URL en Google Cloud Console → Credenciales.
- **MercadoPago y WhatsApp:** sus webhooks apuntan directo a Cloud Run
  (`https://...run.app/api/payments/webhook`, `https://...run.app/api/whatsapp/webhook`).

## 5. Migraciones

- Corren solas en cada deploy, **antes** de cambiar el tráfico.
- Regla: una migración debe funcionar con la versión anterior del código (agregar columnas o tablas
  sí; borrar o renombrar, en dos despliegues).
- **Excepción, una sola vez:** `20261128120000_appointments_real_utc` corrige datos y debe coincidir con
  el código nuevo. Haz ese primer despliegue de noche, cuando nadie reserve, y respalda antes la tabla
  `Appointment`.

## 6. Rollback

Cloud Run guarda cada versión: *Cloud Run → servicio → Revisiones → la anterior → Administrar
tráfico → 100 %*. O desde la terminal:

```bash
gcloud run services update-traffic schedule-backend --region $REGION --to-revisions=REVISION_ANTERIOR=100
```

Las migraciones no se revierten solas; por eso la regla de compatibilidad del punto 5.
