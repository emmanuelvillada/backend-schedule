// src/common/utils/date.ts
//
// Convención de fechas del proyecto:
// - En la base de datos las citas se guardan como instantes UTC REALES.
// - Los horarios (Schedule / EmployeeSchedule: "HH:mm") y los días bloqueados
//   (BusinessClosure: "YYYY-MM-DD") son hora de pared del negocio, en
//   BUSINESS_TIME_ZONE.
// - Toda conversión entre ambos mundos pasa por las funciones de este archivo.
const LOCALE = 'es-CO';
export const BUSINESS_TIME_ZONE = 'America/Bogota';
/** @deprecated usar BUSINESS_TIME_ZONE */
export const DEFAULT_TIME_ZONE = BUSINESS_TIME_ZONE;

export interface ZonedParts {
  date: string; // "YYYY-MM-DD"
  dayOfWeek: number; // 0 = domingo … 6 = sábado
  minutes: number; // minutos desde la medianoche local
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(timeZone: string) {
  let fmt = partsFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    partsFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function rawParts(date: Date, timeZone: string) {
  const map: Record<string, number> = {};
  for (const p of partsFormatter(timeZone).formatToParts(date)) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  return map as Record<
    'year' | 'month' | 'day' | 'hour' | 'minute' | 'second',
    number
  >;
}

// Diferencia (ms) entre la hora de pared en `timeZone` y UTC en ese instante.
function offsetMs(date: Date, timeZone: string): number {
  const p = rawParts(date, timeZone);
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Fecha, día de la semana y minutos del día de un instante, en la zona dada. */
export function getZonedParts(
  date: Date,
  timeZone: string = BUSINESS_TIME_ZONE,
): ZonedParts {
  const p = rawParts(date, timeZone);
  const dayOfWeek = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return {
    date: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
    dayOfWeek,
    minutes: p.hour * 60 + p.minute,
  };
}

/**
 * Convierte una hora de pared del negocio ("YYYY-MM-DD" + "HH:mm") al
 * instante UTC real. Soporta zonas con horario de verano (dos pasadas).
 */
export function zonedTimeToUtc(
  date: string,
  time: string,
  timeZone: string = BUSINESS_TIME_ZONE,
): Date {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi);
  let guess = wallAsUtc - offsetMs(new Date(wallAsUtc), timeZone);
  guess = wallAsUtc - offsetMs(new Date(guess), timeZone);
  return new Date(guess);
}

/** Suma (o resta) días a una fecha de calendario "YYYY-MM-DD". */
export function addDays(date: string, days: number): string {
  const d = new Date(Date.UTC(...ymd(date)) + days * 24 * 60 * 60_000);
  return d.toISOString().slice(0, 10);
}

/** Inicio (inclusive) y fin (exclusivo) del día local en UTC. */
export function zonedDayRange(
  date: string,
  timeZone: string = BUSINESS_TIME_ZONE,
): { start: Date; end: Date } {
  return {
    start: zonedTimeToUtc(date, '00:00', timeZone),
    end: zonedTimeToUtc(addDays(date, 1), '00:00', timeZone),
  };
}

function ymd(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m - 1, d];
}

/** Día de la semana (0–6) de una fecha de calendario "YYYY-MM-DD". */
export function dayOfWeekOf(date: string): number {
  return new Date(Date.UTC(...ymd(date))).getUTCDay();
}

/** "HH:mm" → minutos desde la medianoche. */
export function timeToMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

// Convierte espacios especiales (no separables, estrechos) en espacios normales
const normalizeSpaces = (s: string) => s.replace(/\s+/g, ' ').trim();

export function formatDateEs(
  date: Date,
  timeZone: string = BUSINESS_TIME_ZONE,
): string {
  const day = new Intl.DateTimeFormat(LOCALE, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone,
  }).format(date);

  const time = new Intl.DateTimeFormat(LOCALE, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone,
  }).format(date);

  // "a la 1:00 p. m." vs "a las 3:30 p. m."
  const hour24 = Math.floor(getZonedParts(date, timeZone).minutes / 60);
  const article = hour24 % 12 === 1 ? 'a la' : 'a las';

  return normalizeSpaces(`${day} ${article} ${time}`);
}
