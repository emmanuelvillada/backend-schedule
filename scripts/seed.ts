/**
 * Datos de prueba para desarrollo local. Idempotente: se puede correr varias
 * veces sin duplicar nada.
 *
 *   npm run db:seed
 *
 * Por seguridad SOLO corre contra una base en localhost.
 */
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const PASSWORD = 'Password123!';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error(
    'seed: DATABASE_URL no apunta a localhost; me niego a sembrar datos de prueba ahí.',
  );
  process.exit(1);
}

const prisma = new PrismaClient();

async function upsertUser(
  email: string,
  name: string,
  role: 'CLIENT' | 'BUSINESS_OWNER' | 'EMPLOYEE' | 'ADMIN',
  password: string,
  phone?: string,
) {
  return prisma.user.upsert({
    where: { email },
    update: {},
    create: { email, name, role, password, phone, emailVerified: true },
  });
}

async function main() {
  const password: string = await bcrypt.hash(PASSWORD, 10);

  const admin = await upsertUser(
    'admin@schedule.test',
    'Admin',
    'ADMIN',
    password,
  );
  const owner = await upsertUser(
    'dueno@schedule.test',
    'Dueño Demo',
    'BUSINESS_OWNER',
    password,
    '3001112233',
  );
  const employeeUser = await upsertUser(
    'empleado@schedule.test',
    'Juan Barbero',
    'EMPLOYEE',
    password,
  );
  const client = await upsertUser(
    'cliente@schedule.test',
    'Ana Cliente',
    'CLIENT',
    password,
    '3004445566',
  );

  const business = await prisma.business.upsert({
    where: { ownerId: owner.id },
    update: {},
    create: {
      name: 'Barbería Demo',
      description: 'Negocio de prueba para desarrollo local',
      category: 'BARBERIA',
      ownerId: owner.id,
      address: 'Calle 10 # 43-20, Medellín',
      phone: '6041234567',
      latitude: 6.2088,
      longitude: -75.5671,
    },
  });

  if (
    (await prisma.service.count({ where: { businessId: business.id } })) === 0
  ) {
    await prisma.service.createMany({
      data: [
        { name: 'Corte', durationMin: 30, price: 25000 },
        { name: 'Barba', durationMin: 20, price: 15000 },
        { name: 'Corte + barba', durationMin: 50, price: 35000 },
      ].map((s) => ({ ...s, businessId: business.id })),
    });
  }

  // Lunes a sábado, 9:00–18:00 (hora de Bogotá)
  await prisma.schedule.deleteMany({ where: { businessId: business.id } });
  await prisma.schedule.createMany({
    data: [1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
      businessId: business.id,
      dayOfWeek,
      openTime: '09:00',
      closeTime: '18:00',
    })),
  });

  const services = await prisma.service.findMany({
    where: { businessId: business.id },
    select: { id: true },
  });
  await prisma.employee.upsert({
    where: { userId: employeeUser.id },
    update: {},
    create: {
      userId: employeeUser.id,
      businessId: business.id,
      services: { connect: services },
    },
  });

  console.log(`
Datos de prueba listos (contraseña de todos: ${PASSWORD})
  Admin     ${admin.email}
  Dueño     ${owner.email}   → ${business.name}
  Empleado  ${employeeUser.email}
  Cliente   ${client.email}
`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());
