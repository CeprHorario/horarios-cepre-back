import {
  dayLabel,
  explainTeacherUnavailable,
  hhmm,
  type TeacherAvailabilityDiagnosis,
} from './teacher-unavailable-reason';

const ok: TeacherAvailabilityDiagnosis = {
  active: true,
  role: 'profesor',
  teacherCourse: 'Química',
  recordCourse: 'Química',
  sameCourse: true,
  covered: true,
  ranges: '16:00–20:25',
  busySchedule: false,
  conflictClasses: null,
  busyCoverage: false,
  busyPart: false,
  busyRequest: false,
};
const regular = {
  dayLabel: 'viernes',
  start: '17:30',
  end: '18:10',
  advanced: false,
};
const advanced = { ...regular, advanced: true };

describe('Motivo por el que no se puede asignar un docente reemplazante', () => {
  it('correo que no es docente del proceso', () => {
    expect(explainTeacherUnavailable(undefined, regular)).toBe(
      'El correo no corresponde a un docente registrado en este proceso',
    );
  });

  it.each([[{ active: false }], [{ role: 'monitor' }]])(
    'cuenta inactiva o sin rol docente %j',
    (patch) => {
      expect(explainTeacherUnavailable({ ...ok, ...patch }, regular)).toMatch(
        /no está activa como docente/,
      );
    },
  );

  it('docente de otro curso nombra ambos cursos', () => {
    expect(
      explainTeacherUnavailable(
        { ...ok, sameCourse: false, teacherCourse: 'Biología' },
        regular,
      ),
    ).toBe(
      'No se puede asignar: es docente de Biología y el bloque es de Química',
    );
  });

  it('sin disponibilidad ese día', () => {
    expect(
      explainTeacherUnavailable(
        { ...ok, covered: false, ranges: null },
        regular,
      ),
    ).toBe('No se puede asignar: no registró disponibilidad el viernes');
  });

  it('disponibilidad que no cubre el bloque muestra lo registrado', () => {
    expect(
      explainTeacherUnavailable(
        { ...ok, covered: false, ranges: '18:15–20:25' },
        regular,
      ),
    ).toBe(
      'No se puede asignar: no tiene disponibilidad que cubra 17:30–18:10 el viernes; registró 18:15–20:25',
    );
  });

  it('en una jornada adelantada aclara que se usa el día académico, no el domingo', () => {
    expect(
      explainTeacherUnavailable(
        { ...ok, covered: false, ranges: null },
        advanced,
      ),
    ).toBe(
      'No se puede asignar: no registró disponibilidad el viernes (día académico de esta jornada adelantada)',
    );
  });

  it('clase propia a esa hora nombra el salón', () => {
    expect(
      explainTeacherUnavailable(
        { ...ok, busySchedule: true, conflictClasses: 'S-309 Sociales' },
        advanced,
      ),
    ).toBe(
      'No se puede asignar: tiene clase de 17:30 a 18:10 el viernes (día académico de esta jornada adelantada) en S-309 Sociales',
    );
  });

  it.each([['busyCoverage'], ['busyPart'], ['busyRequest']])(
    'ya ocupado por %s',
    (flag) => {
      expect(explainTeacherUnavailable({ ...ok, [flag]: true }, regular)).toBe(
        'No se puede asignar: ya cubre otro bloque que se cruza con este horario',
      );
    },
  );

  it('reúne todas las causas en orden de prioridad', () => {
    expect(
      explainTeacherUnavailable(
        {
          ...ok,
          sameCourse: false,
          teacherCourse: 'Biología',
          covered: false,
          ranges: null,
          busySchedule: true,
          conflictClasses: 'B-101',
          busyPart: true,
        },
        regular,
      ),
    ).toBe(
      'No se puede asignar: es docente de Biología y el bloque es de Química; no registró disponibilidad el viernes; tiene clase de 17:30 a 18:10 el viernes en B-101; ya cubre otro bloque que se cruza con este horario',
    );
  });

  it('si todas las condiciones pasan (carrera entre consultas) usa un mensaje genérico', () => {
    expect(explainTeacherUnavailable(ok, regular)).toBe(
      'El docente no está disponible en todo el bloque',
    );
  });

  it('formatea días y horas', () => {
    expect(dayLabel('2026-12-20')).toBe('domingo');
    expect(dayLabel('2026-12-25')).toBe('viernes');
    expect(dayLabel('2026-12-23')).toBe('miércoles');
    expect(hhmm(1050)).toBe('17:30');
    expect(hhmm(65)).toBe('01:05');
  });
});
