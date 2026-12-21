import {
  availabilityWeekday,
  explainPlanning,
  weekDays,
  weekdayLabels,
} from './session-week';

describe('Día de disponibilidad para partes', () => {
  it('en un día regular usa el día de la semana de la fecha', () => {
    expect(availabilityWeekday('2026-12-25').values).toEqual(['FRIDAY']);
  });

  it('en una jornada adelantada usa el día académico del parte, sin depender del plan', () => {
    // Domingo 20/12 ejecuta la jornada académica del viernes 25/12.
    const sql = availabilityWeekday('2026-12-20', '2026-12-25');
    expect(sql.values).toEqual(['FRIDAY']);
    expect(sql.sql).not.toContain('session_week_plans');
  });

  it('un domingo sin fecha académica consulta el plan de la semana siguiente', () => {
    const sql = availabilityWeekday('2026-12-20');
    expect(sql.sql).toContain('session_week_plans');
    expect(sql.values).toContainEqual(new Date('2026-12-21'));
  });
});

describe('Etiquetas de días del planificador', () => {
  it('muestra los días con tildes sin tocar los valores del enum', () => {
    expect(weekdayLabels[3]).toBe('Miércoles');
    expect(weekdayLabels[6]).toBe('Sábado');
    expect(weekDays[3]).toBe('Miercoles');
    expect(weekDays[6]).toBe('Sabado');
  });
});

describe('Causas del planificador (H15)', () => {
  const now = new Date('2026-11-22T12:00:00Z');
  const open = { cutoff: '2026-11-22T20:00:00.000Z', canChoose: true };
  const late = { cutoff: '2026-11-22T11:00:00.000Z', canChoose: false };
  const ready = { currentGenerated: true, nextGenerated: false, now };
  const explain = (
    window: Partial<{
      enabled: boolean;
      scheduled: boolean;
      days: (typeof open)[];
    }>,
    state: Partial<typeof ready> = {},
  ) =>
    explainPlanning(
      { enabled: true, scheduled: true, days: [open, late], ...window },
      { ...ready, ...state },
    );

  it('sin bloqueo: blockedReason null y reason solo en los días vencidos', () => {
    const result = explain({});
    expect(result.canChoose).toBe(true);
    expect(result.blockedReason).toBeNull();
    expect(result.days[0]).not.toHaveProperty('reason');
    expect(result.days[1]).toMatchObject({
      canChoose: false,
      reason: 'DEADLINE_PASSED',
    });
  });

  it('respeta la precedencia de causas', () => {
    expect(explain({ enabled: false, days: [late] }).blockedReason).toBe(
      'GENERATION_DISABLED',
    );
    expect(
      explain({ enabled: false, scheduled: false, days: [] }).blockedReason,
    ).toBe('GENERATION_DISABLED');
    expect(explain({ scheduled: false, days: [] }).blockedReason).toBe(
      'NO_SCHEDULES',
    );
    expect(explain({ days: [] }).blockedReason).toBe('OUT_OF_PERIOD');
    expect(
      explain({ days: [] }, { currentGenerated: false }).blockedReason,
    ).toBe('OUT_OF_PERIOD');
    expect(explain({}, { currentGenerated: false }).blockedReason).toBe(
      'CURRENT_NOT_GENERATED',
    );
    expect(
      explain({}, { currentGenerated: false, nextGenerated: true })
        .blockedReason,
    ).toBe('CURRENT_NOT_GENERATED');
    expect(explain({}, { nextGenerated: true }).blockedReason).toBe(
      'ALREADY_GENERATED',
    );
    expect(explain({ days: [late] }).blockedReason).toBe('DEADLINE_PASSED');
  });

  it('la causa por día sigue la misma precedencia y no altera canChoose', () => {
    const disabled = { ...late, canChoose: false };
    expect(explain({ enabled: false, days: [disabled] }).days[0].reason).toBe(
      'GENERATION_DISABLED',
    );
    const pending = explain({}, { currentGenerated: false });
    expect(pending.days.map((d) => [d.canChoose, d.reason])).toEqual([
      [false, 'CURRENT_NOT_GENERATED'],
      [false, 'CURRENT_NOT_GENERATED'],
    ]);
    expect(explain({}, { nextGenerated: true }).days[0].reason).toBe(
      'ALREADY_GENERATED',
    );
  });
});
