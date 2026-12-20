import { availabilityWeekday } from './session-week';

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
