/**
 * Datos de prueba para desarrollo local. Idempotente: se puede correr varias
 * veces sin duplicar nada.
 *
 *   npm run db:seed
 *
 * Por seguridad SOLO corre contra una base en localhost.
 *
 * Los negocios están pensados para cubrir casos distintos (ver SEED_BUSINESSES):
 * con y sin trabajadores, trabajadores con horario propio y solo algunos
 * servicios, abiertos el domingo, solo fines de semana, días bloqueados,
 * sin ubicación, lejos (Bogotá), suspendido, con y sin reseñas.
 *
 * Las citas y reseñas de prueba se borran y se vuelven a crear en cada corrida
 * (llevan la marca SEED_TAG en `notes`), para que las "próximas" citas siempre
 * queden en el futuro.
 */
import {
  PrismaClient,
  BusinessCategory,
  AppointmentStatus,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import {
  addDays,
  dayOfWeekOf,
  getZonedParts,
  zonedTimeToUtc,
} from '../src/common/utils/date';

const PASSWORD = 'Password123!';
const SEED_TAG = '[seed]';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error(
    'seed: DATABASE_URL no apunta a localhost; me niego a sembrar datos de prueba ahí.',
  );
  process.exit(1);
}

const prisma = new PrismaClient();

// ── Tipos de la definición de datos ──────────────────────────────────

/** dayOfWeek (0 = domingo … 6 = sábado) → [apertura, cierre] en hora de Bogotá */
type WeekHours = Partial<Record<number, [string, string]>>;

interface SeedService {
  name: string;
  durationMin: number;
  price: number;
  description?: string;
  isActive?: boolean;
}

interface SeedEmployee {
  email: string;
  name: string;
  phone?: string;
  /** Nombres de servicios que atiende; si se omite, todos. */
  services?: string[];
  /** Horario propio; los días que no aparezcan usan el del negocio. */
  hours?: WeekHours;
}

interface SeedReview {
  client: string; // email
  rating: number;
  comment?: string;
  ownerReply?: string;
  daysAgo: number;
}

interface SeedBusiness {
  owner: { email: string; name: string; phone?: string };
  name: string;
  description: string;
  category: BusinessCategory;
  address: string;
  phone: string;
  latitude?: number;
  longitude?: number;
  isActive?: boolean;
  /** Imágenes servidas por el frontend (public/images). */
  images: string[];
  services: SeedService[];
  hours: WeekHours;
  employees?: SeedEmployee[];
  /** Días bloqueados, contados desde hoy. */
  closures?: { inDays: number; reason: string }[];
  reviews?: SeedReview[];
}

const days = (list: number[], open: string, close: string): WeekHours =>
  Object.fromEntries(list.map((d) => [d, [open, close]]));

const MON_FRI = [1, 2, 3, 4, 5];
const MON_SAT = [1, 2, 3, 4, 5, 6];
const ALL_WEEK = [0, 1, 2, 3, 4, 5, 6];

// ── Clientes ─────────────────────────────────────────────────────────

const CLIENTS = [
  { email: 'cliente@schedule.test', name: 'Ana Cliente', phone: '3004445566' },
  { email: 'maria@schedule.test', name: 'María Gómez', phone: '3011234567' },
  { email: 'pedro@schedule.test', name: 'Pedro Ramírez', phone: '3029876543' },
  { email: 'laura@schedule.test', name: 'Laura Restrepo', phone: '3035551234' },
];

// ── Negocios ─────────────────────────────────────────────────────────

const SEED_BUSINESSES: SeedBusiness[] = [
  {
    // El negocio "de siempre": se conservan sus usuarios para no romper nada.
    owner: {
      email: 'dueno@schedule.test',
      name: 'Dueño Demo',
      phone: '3001112233',
    },
    name: 'Barbería Demo',
    description:
      'Cortes clásicos y modernos, arreglo de barba con toalla caliente. Dos barberos con horarios distintos.',
    category: 'BARBERIA',
    address: 'Calle 10 # 43-20, El Poblado, Medellín',
    phone: '6041234567',
    latitude: 6.2088,
    longitude: -75.5671,
    images: ['/images/barbershop.jpg'],
    services: [
      { name: 'Corte', durationMin: 30, price: 25000 },
      { name: 'Barba', durationMin: 20, price: 15000 },
      { name: 'Corte + barba', durationMin: 50, price: 35000 },
      { name: 'Diseño de cejas', durationMin: 15, price: 10000 },
    ],
    hours: days(MON_SAT, '09:00', '18:00'),
    employees: [
      { email: 'empleado@schedule.test', name: 'Juan Barbero' },
      {
        // Turno de tarde/noche y solo cortes: prueba horario propio + subconjunto de servicios.
        email: 'carlos.barbero@schedule.test',
        name: 'Carlos Barbero',
        services: ['Corte', 'Corte + barba'],
        hours: days([2, 3, 4, 5, 6], '12:00', '20:00'),
      },
    ],
    reviews: [
      {
        client: 'maria@schedule.test',
        rating: 5,
        comment: 'Excelente corte, muy puntuales.',
        daysAgo: 20,
        ownerReply: '¡Gracias María, te esperamos pronto!',
      },
      {
        client: 'pedro@schedule.test',
        rating: 4,
        comment: 'Buen servicio, aunque esperé 10 minutos.',
        daysAgo: 12,
      },
      {
        client: 'laura@schedule.test',
        rating: 5,
        comment: 'Le hicieron el corte a mi hijo, quedó perfecto.',
        daysAgo: 5,
      },
    ],
  },
  {
    owner: {
      email: 'spa@schedule.test',
      name: 'Valentina Ospina',
      phone: '3101112233',
    },
    name: 'Spa Serenidad',
    description:
      'Masajes relajantes, faciales y circuito de aguas. Abierto también los domingos.',
    category: 'SPA',
    address: 'Carrera 35 # 8A-30, Provenza, Medellín',
    phone: '6043214567',
    latitude: 6.2006,
    longitude: -75.5737,
    images: ['/images/spa.jpg'],
    services: [
      {
        name: 'Masaje relajante',
        durationMin: 60,
        price: 120000,
        description: 'Masaje de cuerpo completo con aceites esenciales.',
      },
      { name: 'Masaje de piedras calientes', durationMin: 90, price: 180000 },
      { name: 'Limpieza facial profunda', durationMin: 60, price: 95000 },
      {
        name: 'Día de spa completo',
        durationMin: 180,
        price: 350000,
        description: 'Masaje, facial y circuito de aguas.',
      },
      // Servicio desactivado: no debe aparecer al reservar.
      {
        name: 'Envoltura de chocolate',
        durationMin: 60,
        price: 110000,
        isActive: false,
      },
    ],
    hours: {
      ...days([2, 3, 4, 5, 6], '10:00', '20:00'),
      0: ['10:00', '16:00'],
    },
    employees: [
      {
        email: 'sofia.masajista@schedule.test',
        name: 'Sofía Masajista',
        services: [
          'Masaje relajante',
          'Masaje de piedras calientes',
          'Día de spa completo',
        ],
      },
      {
        email: 'camila.esteticista@schedule.test',
        name: 'Camila Esteticista',
        services: ['Limpieza facial profunda', 'Día de spa completo'],
        hours: days([2, 3, 4, 5], '14:00', '20:00'),
      },
      {
        email: 'daniel.masajista@schedule.test',
        name: 'Daniel Masajista',
        services: ['Masaje relajante'],
        hours: { 6: ['10:00', '20:00'], 0: ['10:00', '16:00'] },
      },
    ],
    closures: [{ inDays: 7, reason: 'Mantenimiento del circuito de aguas' }],
    reviews: [
      {
        client: 'cliente@schedule.test',
        rating: 5,
        comment: 'El masaje de piedras es increíble.',
        daysAgo: 30,
      },
      {
        client: 'maria@schedule.test',
        rating: 5,
        comment: 'Ambiente muy tranquilo, volveré.',
        daysAgo: 18,
        ownerReply: 'Gracias por visitarnos 💆‍♀️',
      },
      { client: 'laura@schedule.test', rating: 4, daysAgo: 9 },
    ],
  },
  {
    owner: {
      email: 'taller@schedule.test',
      name: 'Jorge Mejía',
      phone: '3112223344',
    },
    name: 'Taller Mecánico Los Colores',
    description:
      'Mantenimiento preventivo, frenos, suspensión y diagnóstico computarizado. Sábados solo en la mañana.',
    category: 'MECANICA',
    address: 'Calle 53 # 74-15, Los Colores, Medellín',
    phone: '6042345678',
    latitude: 6.2555,
    longitude: -75.588,
    images: ['/images/mechanic.jpg'],
    // Sin trabajadores: la disponibilidad sale del horario del negocio.
    services: [
      { name: 'Cambio de aceite', durationMin: 45, price: 140000 },
      { name: 'Revisión de frenos', durationMin: 60, price: 80000 },
      { name: 'Diagnóstico computarizado', durationMin: 30, price: 60000 },
      { name: 'Mantenimiento general', durationMin: 180, price: 450000 },
    ],
    hours: { ...days(MON_FRI, '07:00', '17:00'), 6: ['08:00', '12:00'] },
    reviews: [
      {
        client: 'pedro@schedule.test',
        rating: 4,
        comment: 'Honestos con el precio.',
        daysAgo: 25,
      },
      {
        client: 'maria@schedule.test',
        rating: 3,
        comment: 'Buen trabajo pero se demoraron más de lo dicho.',
        daysAgo: 14,
        ownerReply: 'Tienes razón, tuvimos un repuesto atrasado. Disculpa.',
      },
    ],
  },
  {
    owner: {
      email: 'belleza@schedule.test',
      name: 'Natalia Cardona',
      phone: '3123334455',
    },
    name: 'Studio Belleza Laureles',
    description:
      'Peinados, color, manicure y pedicure. Atención con cita previa.',
    category: 'BELLEZA',
    address: 'Circular 4 # 70-10, Laureles, Medellín',
    phone: '6043456789',
    latitude: 6.2446,
    longitude: -75.5958,
    images: ['/images/beauty.jpg'],
    services: [
      { name: 'Manicure tradicional', durationMin: 45, price: 30000 },
      { name: 'Manicure semipermanente', durationMin: 60, price: 55000 },
      { name: 'Pedicure', durationMin: 60, price: 40000 },
      { name: 'Corte y cepillado', durationMin: 60, price: 60000 },
      { name: 'Tinte completo', durationMin: 120, price: 150000 },
    ],
    hours: days(MON_SAT, '08:00', '19:00'),
    employees: [
      {
        email: 'paola.manicurista@schedule.test',
        name: 'Paola Manicurista',
        services: [
          'Manicure tradicional',
          'Manicure semipermanente',
          'Pedicure',
        ],
      },
      {
        email: 'andres.estilista@schedule.test',
        name: 'Andrés Estilista',
        services: ['Corte y cepillado', 'Tinte completo'],
        hours: days([3, 4, 5, 6], '10:00', '19:00'),
      },
    ],
    closures: [{ inDays: 3, reason: 'Capacitación del equipo' }],
    reviews: [
      {
        client: 'laura@schedule.test',
        rating: 5,
        comment: 'Paola es una artista con las uñas.',
        daysAgo: 11,
      },
      { client: 'cliente@schedule.test', rating: 5, daysAgo: 6 },
    ],
  },
  {
    owner: {
      email: 'gym@schedule.test',
      name: 'Felipe Álzate',
      phone: '3134445566',
    },
    name: 'FitZone Envigado',
    description:
      'Entrenamiento personalizado y clases funcionales. Abierto todos los días desde las 5 a.m.',
    category: 'OTRO',
    address: 'Carrera 43A # 38 Sur-35, Envigado',
    phone: '6044567890',
    latitude: 6.1719,
    longitude: -75.5878,
    images: ['/images/gym.jpg'],
    services: [
      { name: 'Entrenamiento personalizado', durationMin: 60, price: 50000 },
      { name: 'Valoración física', durationMin: 30, price: 30000 },
      { name: 'Clase funcional', durationMin: 45, price: 20000 },
    ],
    hours: days(ALL_WEEK, '05:00', '22:00'),
    employees: [
      {
        email: 'mateo.entrenador@schedule.test',
        name: 'Mateo Entrenador',
        hours: days(ALL_WEEK, '05:00', '13:00'),
      },
      {
        email: 'julieta.entrenadora@schedule.test',
        name: 'Julieta Entrenadora',
        hours: days(MON_FRI, '14:00', '22:00'),
      },
    ],
    reviews: [
      {
        client: 'pedro@schedule.test',
        rating: 5,
        comment: 'Mateo te exige pero se ven resultados.',
        daysAgo: 8,
      },
    ],
  },
  {
    // Negocio nuevo: sin reseñas, un solo barbero, solo entre semana.
    owner: {
      email: 'clasica@schedule.test',
      name: 'Hernán Zapata',
      phone: '3145556677',
    },
    name: 'Barbería Clásica Centro',
    description:
      'Barbería tradicional en el centro. Recién llegados a la plataforma.',
    category: 'BARBERIA',
    address: 'Calle 52 # 49-30, La Candelaria, Medellín',
    phone: '6045678901',
    latitude: 6.2476,
    longitude: -75.5658,
    images: ['/images/barbershop.jpg'],
    services: [
      { name: 'Corte clásico', durationMin: 30, price: 18000 },
      { name: 'Afeitado con navaja', durationMin: 30, price: 15000 },
    ],
    hours: days(MON_FRI, '09:00', '17:00'),
    employees: [{ email: 'luis.barbero@schedule.test', name: 'Luis Barbero' }],
  },
  {
    // Fines de semana solamente y sin trabajadores.
    owner: {
      email: 'lavadero@schedule.test',
      name: 'Sergio Vélez',
      phone: '3156667788',
    },
    name: 'AutoBrillo Bello',
    description:
      'Lavado de carros y motos, polichado y limpieza de tapicería. Solo fines de semana.',
    category: 'OTRO',
    address: 'Diagonal 50 # 45-12, Bello',
    phone: '6046789012',
    latitude: 6.3373,
    longitude: -75.5579,
    images: ['/images/carwash.jpg'],
    services: [
      { name: 'Lavado sencillo', durationMin: 30, price: 25000 },
      { name: 'Lavado + polichado', durationMin: 90, price: 70000 },
      { name: 'Limpieza de tapicería', durationMin: 120, price: 120000 },
    ],
    hours: { 6: ['08:00', '17:00'], 0: ['08:00', '14:00'] },
    reviews: [
      {
        client: 'maria@schedule.test',
        rating: 4,
        comment: 'El carro quedó como nuevo.',
        daysAgo: 15,
      },
    ],
  },
  {
    // Sin coordenadas: no debe salir en "Cerca de ti".
    owner: {
      email: 'unas@schedule.test',
      name: 'Daniela Ríos',
      phone: '3167778899',
    },
    name: 'Uñas & Glam Sabaneta',
    description:
      'Uñas acrílicas, en gel y decoración. (Negocio sin ubicación en el mapa.)',
    category: 'BELLEZA',
    address: 'Calle 75 Sur # 43A-20, Sabaneta',
    phone: '6047890123',
    images: ['/images/beauty.jpg'],
    services: [
      { name: 'Uñas acrílicas', durationMin: 90, price: 90000 },
      { name: 'Uñas en gel', durationMin: 75, price: 70000 },
    ],
    hours: days([2, 3, 4, 5, 6], '10:00', '19:00'),
    employees: [
      { email: 'karen.manicurista@schedule.test', name: 'Karen Manicurista' },
    ],
  },
  {
    // Lejos (Bogotá): aparece en "Cerca de ti" pero al final, con muchos km.
    owner: {
      email: 'spabogota@schedule.test',
      name: 'Ricardo Torres',
      phone: '3178889900',
    },
    name: 'Spa Usaquén',
    description: 'Spa urbano en el norte de Bogotá.',
    category: 'SPA',
    address: 'Carrera 6 # 119-24, Usaquén, Bogotá',
    phone: '6017890123',
    latitude: 4.6946,
    longitude: -74.0306,
    images: ['/images/spa.jpg'],
    services: [
      { name: 'Masaje descontracturante', durationMin: 60, price: 140000 },
      { name: 'Exfoliación corporal', durationMin: 45, price: 90000 },
    ],
    hours: days(MON_SAT, '09:00', '19:00'),
    reviews: [
      {
        client: 'laura@schedule.test',
        rating: 5,
        comment: 'Vale cada peso.',
        daysAgo: 40,
      },
      { client: 'pedro@schedule.test', rating: 4, daysAgo: 22 },
    ],
  },
  {
    // Suspendido por el admin: no debe aparecer en el listado público.
    owner: {
      email: 'suspendido@schedule.test',
      name: 'Óscar Suspendido',
      phone: '3189990011',
    },
    name: 'Barbería Suspendida Itagüí',
    description:
      'Negocio suspendido por el administrador (para probar el panel de admin).',
    category: 'BARBERIA',
    address: 'Carrera 50 # 51-20, Itagüí',
    phone: '6048901234',
    latitude: 6.1846,
    longitude: -75.5991,
    isActive: false,
    images: ['/images/barbershop.jpg'],
    services: [{ name: 'Corte', durationMin: 30, price: 15000 }],
    hours: days(MON_SAT, '09:00', '18:00'),
  },
];

// ── Helpers ──────────────────────────────────────────────────────────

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

const today = () => getZonedParts(new Date()).date;

/** Primer día (desde hoy + offset) en que el negocio abre; null si no abre nunca. */
function nextOpenDate(hours: WeekHours, fromOffset: number): string | null {
  for (let i = fromOffset; i < fromOffset + 14; i++) {
    const date = addDays(today(), i);
    if (hours[dayOfWeekOf(date)]) return date;
  }
  return null;
}

/** Último día (hasta hoy - offset) en que el negocio abrió. */
function previousOpenDate(hours: WeekHours, daysAgo: number): string | null {
  for (let i = daysAgo; i < daysAgo + 14; i++) {
    const date = addDays(today(), -i);
    if (hours[dayOfWeekOf(date)]) return date;
  }
  return null;
}

async function createAppointment(opts: {
  businessId: string;
  clientId: string;
  employeeId?: string;
  service: { id: string; durationMin: number; price: number };
  date: string;
  time: string;
  status: AppointmentStatus;
  note?: string;
}) {
  const startTime = zonedTimeToUtc(opts.date, opts.time);
  const endTime = new Date(
    startTime.getTime() + opts.service.durationMin * 60_000,
  );
  return prisma.appointment.create({
    data: {
      businessId: opts.businessId,
      clientId: opts.clientId,
      employeeId: opts.employeeId,
      startTime,
      endTime,
      status: opts.status,
      notes: `${SEED_TAG} ${opts.note ?? ''}`.trim(),
      // Ya "notificadas": que el cron de recordatorios no las procese.
      notificationSent: true,
      services: {
        create: { serviceId: opts.service.id, priceAtTime: opts.service.price },
      },
    },
  });
}

// ── Siembra ──────────────────────────────────────────────────────────

async function seedBusiness(spec: SeedBusiness, password: string) {
  const owner = await upsertUser(
    spec.owner.email,
    spec.owner.name,
    'BUSINESS_OWNER',
    password,
    spec.owner.phone,
  );

  const data = {
    name: spec.name,
    description: spec.description,
    category: spec.category,
    address: spec.address,
    phone: spec.phone,
    latitude: spec.latitude ?? null,
    longitude: spec.longitude ?? null,
    isActive: spec.isActive ?? true,
  };
  const business = await prisma.business.upsert({
    where: { ownerId: owner.id },
    update: data,
    create: { ...data, ownerId: owner.id },
  });

  // Imágenes: solo se reemplazan las sembradas (path "seed/..."), no las que
  // hayas subido a mano.
  await prisma.businessImage.deleteMany({
    where: { businessId: business.id, path: { startsWith: 'seed/' } },
  });
  await prisma.businessImage.createMany({
    data: spec.images.map((url, position) => ({
      businessId: business.id,
      url,
      path: `seed/${url.split('/').pop()}`,
      position,
    })),
  });

  // Servicios: se crean los que falten (por nombre); los existentes se dejan
  // como estén salvo isActive, para que el caso "desactivado" se mantenga.
  for (const s of spec.services) {
    const existing = await prisma.service.findFirst({
      where: { businessId: business.id, name: s.name },
    });
    if (existing) {
      await prisma.service.update({
        where: { id: existing.id },
        data: { isActive: s.isActive ?? true },
      });
    } else {
      await prisma.service.create({
        data: {
          businessId: business.id,
          name: s.name,
          description: s.description,
          durationMin: s.durationMin,
          price: s.price,
          isActive: s.isActive ?? true,
        },
      });
    }
  }
  const services = await prisma.service.findMany({
    where: { businessId: business.id },
  });
  const serviceByName = new Map(services.map((s) => [s.name, s]));
  const activeServices = services.filter((s) => s.isActive);

  // Horario semanal del negocio
  await prisma.schedule.deleteMany({ where: { businessId: business.id } });
  await prisma.schedule.createMany({
    data: Object.entries(spec.hours).map(([day, [openTime, closeTime]]) => ({
      businessId: business.id,
      dayOfWeek: Number(day),
      openTime,
      closeTime,
    })),
  });

  // Trabajadores, sus servicios y su horario propio
  const employees: {
    id: string;
    serviceIds: Set<string>;
    hours?: WeekHours;
  }[] = [];
  for (const e of spec.employees ?? []) {
    const user = await upsertUser(
      e.email,
      e.name,
      'EMPLOYEE',
      password,
      e.phone,
    );
    const serviceIds = (e.services ?? activeServices.map((s) => s.name)).map(
      (name) => {
        const svc = serviceByName.get(name);
        if (!svc)
          throw new Error(`seed: "${name}" no es un servicio de ${spec.name}`);
        return { id: svc.id };
      },
    );
    const employee = await prisma.employee.upsert({
      where: { userId: user.id },
      update: { businessId: business.id, services: { set: serviceIds } },
      create: {
        userId: user.id,
        businessId: business.id,
        services: { connect: serviceIds },
      },
    });
    await prisma.employeeSchedule.deleteMany({
      where: { employeeId: employee.id },
    });
    if (e.hours) {
      await prisma.employeeSchedule.createMany({
        data: Object.entries(e.hours).map(([day, [startTime, endTime]]) => ({
          employeeId: employee.id,
          dayOfWeek: Number(day),
          startTime,
          endTime,
        })),
      });
    }
    employees.push({
      id: employee.id,
      serviceIds: new Set(serviceIds.map((s) => s.id)),
      hours: e.hours,
    });
  }

  // Días bloqueados (relativos a hoy, así que se recrean en cada corrida)
  await prisma.businessClosure.deleteMany({
    where: { businessId: business.id },
  });
  if (spec.closures?.length) {
    await prisma.businessClosure.createMany({
      data: spec.closures.map((c) => ({
        businessId: business.id,
        date: addDays(today(), c.inDays),
        reason: c.reason,
      })),
    });
  }

  return { spec, owner, business, activeServices, employees };
}

type SeededBusiness = Awaited<ReturnType<typeof seedBusiness>>;

/** Borra las citas de prueba de corridas anteriores (y lo que cuelga de ellas). */
async function clearSeedAppointments() {
  const where = { notes: { startsWith: SEED_TAG } };
  const ids = (
    await prisma.appointment.findMany({ where, select: { id: true } })
  ).map((a) => a.id);
  if (ids.length === 0) return;
  await prisma.review.deleteMany({ where: { appointmentId: { in: ids } } });
  await prisma.payment.deleteMany({ where: { appointmentId: { in: ids } } });
  await prisma.appointmentService.deleteMany({
    where: { appointmentId: { in: ids } },
  });
  await prisma.appointment.deleteMany({ where: { id: { in: ids } } });
}

/** Una cita COMPLETED en el pasado por cada reseña, más la reseña. */
async function seedReviews(
  b: SeededBusiness,
  clients: Map<string, { id: string }>,
) {
  for (const [i, r] of (b.spec.reviews ?? []).entries()) {
    const client = clients.get(r.client);
    const date = previousOpenDate(b.spec.hours, r.daysAgo);
    if (!client || !date) continue;
    const service = b.activeServices[i % b.activeServices.length];
    const employee = b.employees.find((e) => e.serviceIds.has(service.id));
    // Dentro del horario del trabajador si tiene uno propio ese día.
    const dow = dayOfWeekOf(date);
    const [open] = employee?.hours?.[dow] ?? b.spec.hours[dow]!;
    const appt = await createAppointment({
      businessId: b.business.id,
      clientId: client.id,
      employeeId: employee?.id,
      service,
      date,
      time: open,
      status: 'COMPLETED',
    });
    await prisma.review.create({
      data: {
        businessId: b.business.id,
        clientId: client.id,
        appointmentId: appt.id,
        rating: r.rating,
        comment: r.comment,
        ownerReply: r.ownerReply,
        ownerRepliedAt: r.ownerReply ? new Date() : null,
        createdAt: zonedTimeToUtc(date, '20:00'),
      },
    });
  }
}

/** Citas de Ana (cliente@) en distintos estados, para probar su panel. */
async function seedClientAppointments(
  byName: Map<string, SeededBusiness>,
  ana: { id: string },
) {
  const plan: {
    business: string;
    service: string;
    status: AppointmentStatus;
    when: 'future' | 'past';
    offset: number;
    time: string;
    note: string;
  }[] = [
    {
      business: 'Barbería Demo',
      service: 'Corte + barba',
      status: 'CONFIRMED',
      when: 'future',
      offset: 1,
      time: '10:00',
      note: 'Próxima cita confirmada',
    },
    {
      business: 'Spa Serenidad',
      service: 'Masaje relajante',
      status: 'PENDING',
      when: 'future',
      offset: 2,
      time: '15:00',
      note: 'Pendiente de confirmar',
    },
    {
      business: 'Taller Mecánico Los Colores',
      service: 'Cambio de aceite',
      status: 'CANCELLED',
      when: 'future',
      offset: 4,
      time: '08:00',
      note: 'Cancelada',
    },
    // Completada SIN reseña: Ana puede dejarla desde su panel.
    {
      business: 'FitZone Envigado',
      service: 'Valoración física',
      status: 'COMPLETED',
      when: 'past',
      offset: 3,
      time: '07:00',
      note: 'Completada, falta reseña',
    },
  ];

  for (const p of plan) {
    const b = byName.get(p.business);
    const service = b?.activeServices.find((s) => s.name === p.service);
    if (!b || !service) continue;
    const date =
      p.when === 'future'
        ? nextOpenDate(b.spec.hours, p.offset)
        : previousOpenDate(b.spec.hours, p.offset);
    if (!date) continue;
    const employee = b.employees.find((e) => e.serviceIds.has(service.id));
    await createAppointment({
      businessId: b.business.id,
      clientId: ana.id,
      employeeId: employee?.id,
      service,
      date,
      time: p.time,
      status: p.status,
      note: p.note,
    });
  }
}

async function main() {
  const password: string = await bcrypt.hash(PASSWORD, 10);

  const admin = await upsertUser(
    'admin@schedule.test',
    'Admin',
    'ADMIN',
    password,
  );

  const clients = new Map<string, { id: string; email: string }>();
  for (const c of CLIENTS) {
    clients.set(
      c.email,
      await upsertUser(c.email, c.name, 'CLIENT', password, c.phone),
    );
  }

  const seeded: SeededBusiness[] = [];
  for (const spec of SEED_BUSINESSES) {
    seeded.push(await seedBusiness(spec, password));
  }
  const byName = new Map(seeded.map((b) => [b.spec.name, b]));

  await clearSeedAppointments();
  for (const b of seeded) await seedReviews(b, clients);
  await seedClientAppointments(byName, clients.get('cliente@schedule.test')!);

  const pad = (s: string, n: number) => s.padEnd(n);
  console.log(`
Datos de prueba listos (contraseña de todos: ${PASSWORD})

  Admin     ${admin.email}
  Clientes  ${CLIENTS.map((c) => c.email).join(', ')}
            (cliente@ tiene citas confirmada, pendiente, cancelada y una completada sin reseña)

  Negocios (dueño → negocio · trabajadores):
${seeded
  .map(
    (b) =>
      `    ${pad(b.owner.email, 28)} ${pad(b.spec.name, 30)} ${b.employees.length} trab.` +
      `${b.spec.isActive === false ? '  [SUSPENDIDO]' : ''}` +
      `${b.spec.latitude === undefined ? '  [sin ubicación]' : ''}`,
  )
  .join('\n')}

  Trabajadores: empleado@schedule.test (Barbería Demo) y <nombre>.<rol>@schedule.test
`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());
