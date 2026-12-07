import { clientCancelError, transitionError } from './appointment-status.rules';

describe('appointment-status.rules', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const past = new Date('2026-12-01T10:00:00Z');
  const future = new Date('2026-12-01T18:00:00Z');

  it.each([
    ['PENDING', 'CONFIRMED'],
    ['PENDING', 'CANCELLED'],
    ['CONFIRMED', 'CANCELLED'],
    ['CONFIRMED', 'COMPLETED'],
    ['PENDING', 'COMPLETED'],
  ] as const)('permite %s → %s', (from, to) => {
    expect(transitionError({ status: from, startTime: past }, to, now)).toBe(
      null,
    );
  });

  it.each([
    ['CANCELLED', 'CONFIRMED'],
    ['CANCELLED', 'PENDING'],
    ['COMPLETED', 'PENDING'],
    ['COMPLETED', 'CANCELLED'],
    ['CONFIRMED', 'PENDING'],
  ] as const)('rechaza %s → %s', (from, to) => {
    expect(
      transitionError({ status: from, startTime: past }, to, now),
    ).not.toBeNull();
  });

  it('no permite completar una cita futura', () => {
    expect(
      transitionError(
        { status: 'CONFIRMED', startTime: future },
        'COMPLETED',
        now,
      ),
    ).toMatch(/todavía no ha empezado/);
  });

  describe('clientCancelError', () => {
    it('no permite cancelar una cita que ya empezó', () => {
      expect(clientCancelError(past, 0, now)).toMatch(/ya empezó/);
    });

    it('sin límite configurado permite cancelar cualquier cita futura', () => {
      expect(
        clientCancelError(new Date('2026-12-01T12:10:00Z'), 0, now),
      ).toBeNull();
    });

    it('respeta la anticipación mínima', () => {
      expect(clientCancelError(future, 8, now)).toMatch(/8 h/); // faltan 6 h
      expect(clientCancelError(future, 4, now)).toBeNull();
    });
  });
});
