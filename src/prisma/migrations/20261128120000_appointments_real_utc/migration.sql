-- Hasta esta versión, el frontend enviaba la hora local del negocio marcada
-- como UTC (ej. una cita a las 10:00 en Bogotá se guardaba como 10:00Z).
-- Desde ahora se guardan instantes UTC reales (10:00 Bogotá = 15:00Z).
--
-- Corrige las citas existentes sumando el desfase de America/Bogota
-- (UTC-5 fijo, Colombia no tiene horario de verano).
--
-- IMPORTANTE: esta migración se debe desplegar JUNTO con la nueva versión del
-- backend y del frontend. Si se corre dos veces, las horas quedan corridas
-- otras 5 h (Prisma la registra en _prisma_migrations y no la repite).
UPDATE "Appointment"
SET "startTime" = "startTime" + INTERVAL '5 hours',
    "endTime"   = "endTime"   + INTERVAL '5 hours';
