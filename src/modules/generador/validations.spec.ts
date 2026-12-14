import {
  exceedsMaxLoad,
  hasClassroomConflict,
  hasTeacherConflict,
  isAvailable,
  normalizeIntervals,
  type AssignmentBlock,
} from './index';

const block = (
  startMinute: number,
  endMinute: number,
  overrides: Partial<AssignmentBlock> = {},
): AssignmentBlock => ({
  weekday: 'Lunes',
  classId: 'salon-a',
  teacherId: 'docente-a',
  startMinute,
  endMinute,
  ...overrides,
});

describe('Generador: reglas puras sin BD', () => {
  describe('disponibilidad', () => {
    it('exige cobertura completa de todos los bloques y del día correcto', () => {
      expect(
        isAvailable([block(480, 600)], [block(480, 520), block(550, 590)]),
      ).toBe(true);
      expect(isAvailable([block(480, 600)], [block(580, 620)])).toBe(false);
      expect(
        isAvailable(
          [block(480, 600)],
          [block(480, 520, { weekday: 'Martes' })],
        ),
      ).toBe(false);
      expect(isAvailable([], [block(480, 520)])).toBe(false);
    });
    it('une intervalos contiguos y solapados sin rellenar huecos', () => {
      expect(
        isAvailable([block(500, 540), block(480, 500)], [block(480, 540)]),
      ).toBe(true);
      expect(
        isAvailable([block(480, 510), block(500, 540)], [block(480, 540)]),
      ).toBe(true);
      expect(
        isAvailable([block(480, 500), block(505, 540)], [block(480, 540)]),
      ).toBe(false);
    });
  });

  describe.each([
    {
      firstShift: 1,
      firstPeriod: 7,
      secondShift: 2,
      secondPeriod: 1,
      start: 720,
      end: 760,
    },
    {
      firstShift: 2,
      firstPeriod: 7,
      secondShift: 3,
      secondPeriod: 1,
      start: 1080,
      end: 1120,
    },
  ])(
    'bloque compartido T$firstShift/$firstPeriod = T$secondShift/$secondPeriod',
    ({ firstShift, firstPeriod, secondShift, secondPeriod, start, end }) => {
      const first = {
        ...block(start, end),
        shiftId: firstShift,
        period: firstPeriod,
        hourSessionId: firstShift * 100 + firstPeriod,
      };
      const second = {
        ...block(start, end),
        shiftId: secondShift,
        period: secondPeriod,
        hourSessionId: secondShift * 100 + secondPeriod,
      };
      it('comparte la disponibilidad por tiempo real, independientemente del ID o turno', () => {
        expect(isAvailable([first], [second])).toBe(true);
      });
      it('rechaza que el mismo docente dicte ambos bloques en distintos salones', () => {
        expect(
          hasTeacherConflict([{ ...second, classId: 'salon-b' }], [first]),
        ).toBe(true);
        expect(
          hasTeacherConflict([first, { ...second, classId: 'salon-b' }], []),
        ).toBe(true);
      });
      it('rechaza usar el mismo salón aunque los docentes sean distintos o no estén asignados', () => {
        expect(
          hasClassroomConflict(
            [{ ...second, teacherId: 'docente-b' }],
            [first],
          ),
        ).toBe(true);
        expect(
          hasClassroomConflict([first, { ...second, teacherId: null }], []),
        ).toBe(true);
      });
      it('permite docentes y salones distintos en paralelo o el mismo bloque otro día', () => {
        const parallel = {
          ...second,
          classId: 'salon-b',
          teacherId: 'docente-b',
        };
        expect(hasTeacherConflict([parallel], [first])).toBe(false);
        expect(hasClassroomConflict([parallel], [first])).toBe(false);
        expect(
          hasTeacherConflict([{ ...second, weekday: 'Martes' }], [first]),
        ).toBe(false);
        expect(
          hasClassroomConflict([{ ...second, weekday: 'Martes' }], [first]),
        ).toBe(false);
      });
    },
  );

  it('detecta también cruces parciales y respeta los bloques consecutivos', () => {
    expect(hasTeacherConflict([block(500, 540)], [block(480, 520)])).toBe(true);
    expect(hasClassroomConflict([block(500, 540)], [block(480, 520)])).toBe(
      true,
    );
    expect(hasTeacherConflict([block(520, 560)], [block(480, 520)])).toBe(
      false,
    );
    expect(hasClassroomConflict([block(520, 560)], [block(480, 520)])).toBe(
      false,
    );
  });

  it('los bloques sin docente no se consideran del mismo docente', () => {
    expect(
      hasTeacherConflict(
        [block(480, 520, { teacherId: null })],
        [block(480, 520, { teacherId: null })],
      ),
    ).toBe(false);
  });

  it.each([
    [0, 7, 7, false],
    [6, 1, 7, false],
    [7, 1, 7, true],
    [0, 1, null, true],
    [0, 0, 0, false],
    [0, 1, 0, true],
    [-1, 1, 7, true],
    [1, -1, 7, true],
    [1.5, 1, 7, true],
    [0, 1, Infinity, true],
    [NaN, 1, 7, true],
  ])(
    'carga actual %s + nueva %s, máximo %s: excede=%s',
    (current, additional, maximum, expected) => {
      expect(exceedsMaxLoad(current, additional, maximum)).toBe(expected);
    },
  );

  it('no modifica las entradas, incluso si están congeladas', () => {
    const first = Object.freeze(block(480, 500));
    const second = Object.freeze(block(500, 520));
    const availability = Object.freeze([second, first]);
    const requested = Object.freeze([Object.freeze(block(480, 520))]);
    expect(isAvailable(availability, requested)).toBe(true);
    expect(normalizeIntervals(availability)).toEqual([block(480, 520)]);
    expect(hasTeacherConflict(requested, availability)).toBe(true);
    expect(hasClassroomConflict(requested, availability)).toBe(true);
    expect(availability).toEqual([second, first]);
    expect(first.endMinute).toBe(500);
  });
});
