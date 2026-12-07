import {
  addDays,
  dayOfWeekOf,
  formatDateEs,
  getZonedParts,
  zonedDayRange,
  zonedTimeToUtc,
} from './date';

describe('date utils (America/Bogota)', () => {
  it('zonedTimeToUtc: 10:00 en Bogotá son las 15:00 UTC', () => {
    expect(zonedTimeToUtc('2026-12-01', '10:00').toISOString()).toBe(
      '2026-12-01T15:00:00.000Z',
    );
  });

  it('zonedTimeToUtc: 21:30 local cae al día siguiente en UTC', () => {
    expect(zonedTimeToUtc('2026-12-01', '21:30').toISOString()).toBe(
      '2026-12-02T02:30:00.000Z',
    );
  });

  it('zonedTimeToUtc soporta zonas con horario de verano', () => {
    // Nueva York en julio es UTC-4
    expect(
      zonedTimeToUtc('2026-07-01', '10:00', 'America/New_York').toISOString(),
    ).toBe('2026-07-01T14:00:00.000Z');
  });

  it('getZonedParts devuelve fecha, día y minutos locales', () => {
    // 02:30Z del 2 de dic = 21:30 del martes 1 de dic en Bogotá
    expect(getZonedParts(new Date('2026-12-02T02:30:00Z'))).toEqual({
      date: '2026-12-01',
      dayOfWeek: 2,
      minutes: 21 * 60 + 30,
    });
  });

  it('zonedDayRange cubre el día local completo', () => {
    const { start, end } = zonedDayRange('2026-12-01');
    expect(start.toISOString()).toBe('2026-12-01T05:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-02T05:00:00.000Z');
  });

  it('addDays y dayOfWeekOf trabajan con fechas de calendario', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(dayOfWeekOf('2026-11-29')).toBe(0); // domingo
  });

  it('formatDateEs muestra la hora local del negocio', () => {
    const label = formatDateEs(new Date('2026-12-01T15:00:00Z'));
    expect(label).toContain('1 de diciembre de 2026');
    expect(label).toMatch(/a las 10:00/);
  });
});
