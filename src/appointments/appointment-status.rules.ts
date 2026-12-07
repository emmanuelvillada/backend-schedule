import { AppointmentStatus } from '@prisma/client';

/**
 * Ciclo de vida de una cita:
 *
 *   PENDING ──► CONFIRMED ──► COMPLETED
 *      │            │
 *      ├────────────┴──► CANCELLED
 *      └──► COMPLETED   (el negocio puede completarla sin confirmar antes)
 *
 * CANCELLED y COMPLETED son finales: una cita cancelada no se reactiva
 * (su franja pudo haberse vuelto a reservar) y una completada no se revierte
 * (afecta estadísticas, reseñas y pagos).
 */
export const ALLOWED_TRANSITIONS: Record<
  AppointmentStatus,
  readonly AppointmentStatus[]
> = {
  PENDING: ['CONFIRMED', 'CANCELLED', 'COMPLETED'],
  CONFIRMED: ['COMPLETED', 'CANCELLED'],
  CANCELLED: [],
  COMPLETED: [],
};

const LABELS: Record<AppointmentStatus, string> = {
  PENDING: 'pendiente',
  CONFIRMED: 'confirmada',
  CANCELLED: 'cancelada',
  COMPLETED: 'completada',
};

/**
 * Devuelve un mensaje de error si la transición no es válida, o null si lo es.
 * Pasar al mismo estado no es una transición (se trata aparte como no-op).
 */
export function transitionError(
  appointment: { status: AppointmentStatus; startTime: Date },
  next: AppointmentStatus,
  now: Date = new Date(),
): string | null {
  if (!ALLOWED_TRANSITIONS[appointment.status].includes(next)) {
    return `Una cita ${LABELS[appointment.status]} no puede pasar a ${LABELS[next]}`;
  }
  if (next === 'COMPLETED' && appointment.startTime > now) {
    return 'No puedes completar una cita que todavía no ha empezado';
  }
  return null;
}

/**
 * Reglas extra cuando quien cancela es el propio cliente: no puede cancelar
 * una cita que ya empezó, ni con menos de `minHours` de anticipación
 * (CLIENT_CANCEL_MIN_HOURS; 0 = sin restricción).
 */
export function clientCancelError(
  startTime: Date,
  minHours: number,
  now: Date = new Date(),
): string | null {
  if (startTime <= now) {
    return 'No puedes cancelar una cita que ya empezó';
  }
  if (
    minHours > 0 &&
    startTime.getTime() - now.getTime() < minHours * 3_600_000
  ) {
    return `Solo puedes cancelar con al menos ${minHours} h de anticipación; comunícate con el negocio`;
  }
  return null;
}
