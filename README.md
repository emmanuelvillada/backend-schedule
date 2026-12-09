# AgendaYa — backend (agendayacol.com)

API REST (NestJS + Prisma + PostgreSQL) para agendar citas en negocios: barberías, spas, talleres,
salones de belleza. Frontend: [schedule-platform-frontend](https://github.com/emmanuelvillada/schedule-platform-frontend).

## Desarrollo local (un comando)

Requisitos: Node 22 y Docker **o** Podman. El frontend debe estar clonado al lado
(`../schedule-platform-frontend`).

```bash
npm install
npm run dev
```

Esto levanta Postgres en un contenedor, aplica las migraciones, carga datos de prueba y arranca:

| Qué      | URL                            |
|----------|--------------------------------|
| Frontend | http://localhost:3001          |
| API      | http://localhost:3000/api      |
| Swagger  | http://localhost:3000/docs     |

Usuarios de prueba (contraseña `Password123!`): `cliente@schedule.test`, `dueno@schedule.test`,
`empleado@schedule.test`, `admin@schedule.test`.

En local **nunca** se usa la base de producción ni se envían correos o WhatsApp reales: los
correos se imprimen en la consola (incluidos los enlaces de verificación y de cambio de contraseña).

```bash
npm run dev -- reset       # borra la base local y empieza de cero
npm run dev -- reinstall   # reinstala las dependencias del frontend
npm run db:seed            # vuelve a cargar los datos de prueba (solo contra localhost)
```

## Tests

```bash
npm test            # unitarios
npm run test:e2e    # e2e (levantan la app completa con Prisma simulado, sin base)
npm run lint
```

## Despliegue

Push a `master` → GitHub Actions corre el CI y, cuando pasa, Railway (repo conectado con *Wait for
CI*) construye la imagen, aplica migraciones y despliega. Configuración inicial paso a paso: [docs/despliegue.md](docs/despliegue.md).
