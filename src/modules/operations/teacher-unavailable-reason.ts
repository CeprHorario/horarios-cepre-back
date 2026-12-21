/** Resultado de evaluar por separado cada condición de disponibilidad de un docente. */
export interface TeacherAvailabilityDiagnosis {
  active: boolean;
  role: string;
  teacherCourse: string | null;
  recordCourse: string | null;
  sameCourse: boolean;
  covered: boolean;
  /** Rangos registrados ese día, ya formateados ("16:00–18:10, 19:00–20:25"). */
  ranges: string | null;
  busySchedule: boolean;
  /** Salones donde tiene clase a esa hora. */
  conflictClasses: string | null;
  busyCoverage: boolean;
  busyPart: boolean;
  busyRequest: boolean;
}

export interface UnavailableContext {
  /** Día cuya disponibilidad se exige: el académico en una jornada adelantada. */
  dayLabel: string;
  start: string;
  end: string;
  /** Fecha académica distinta de la ejecución (jornada adelantada al domingo). */
  advanced: boolean;
  /** Desde un parte ajeno al horario del candidato solo se comunica la causa. */
  omitOtherScheduleDetails?: boolean;
}

const DAY_LABELS = [
  'domingo',
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábado',
];
export const dayLabel = (isoDate: string) =>
  DAY_LABELS[new Date(`${isoDate}T12:00:00Z`).getUTCDay()];
export const hhmm = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * Explica qué condición impide asignar al docente, en vez de un mensaje genérico.
 * Devuelve todas las causas encontradas, en orden de prioridad.
 */
export function explainTeacherUnavailable(
  diagnosis: TeacherAvailabilityDiagnosis | undefined,
  context: UnavailableContext,
): string {
  if (!diagnosis)
    return 'El correo no corresponde a un docente registrado en este proceso';
  if (!diagnosis.active || diagnosis.role !== 'profesor')
    return 'La cuenta de ese correo no está activa como docente en este proceso';
  const reasons: string[] = [];
  if (!diagnosis.sameCourse)
    reasons.push(
      `es docente de ${diagnosis.teacherCourse ?? 'otro curso'} y el bloque es de ${diagnosis.recordCourse ?? 'otro curso'}`,
    );
  const day = context.advanced
    ? `el ${context.dayLabel} (día académico de esta jornada adelantada)`
    : `el ${context.dayLabel}`;
  if (!diagnosis.covered)
    reasons.push(
      diagnosis.ranges
        ? `no tiene disponibilidad que cubra ${context.start}–${context.end} ${day}${context.omitOtherScheduleDetails ? '' : `; registró ${diagnosis.ranges}`}`
        : `no registró disponibilidad ${day}`,
    );
  if (diagnosis.busySchedule)
    reasons.push(
      `tiene clase de ${context.start} a ${context.end} ${day}${diagnosis.conflictClasses && !context.omitOtherScheduleDetails ? ` en ${diagnosis.conflictClasses}` : ''}`,
    );
  if (diagnosis.busyCoverage || diagnosis.busyPart || diagnosis.busyRequest)
    reasons.push('ya cubre otro bloque que se cruza con este horario');
  if (!reasons.length) return 'El docente no está disponible en todo el bloque';
  const text = reasons.join('; ');
  return `No se puede asignar: ${text}`;
}
