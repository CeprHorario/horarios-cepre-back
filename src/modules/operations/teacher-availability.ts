import { availabilityWeekday } from '../class-session-records/session-week';
import { BadRequestException } from '@nestjs/common';
import { Prisma, type ClassSessionRecord } from '../../generated/prisma/client';
import type { SessionTx } from '../class-session-records/session.types';
import {
  dayLabel,
  explainTeacherUnavailable,
  hhmm,
  type TeacherAvailabilityDiagnosis,
} from './teacher-unavailable-reason';

interface Interval {
  start: string;
  end: string;
  startMinute: number;
  endMinute: number;
}
const weekdays = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
];

/**
 * El docente cargó alguna disponibilidad en el proceso. Sin ninguna fila no se sabe si puede,
 * que no es lo mismo que no poder: se valida por curso y cruces, y se muestra marcado.
 */
export const availabilityRegisteredSql = Prisma.sql`EXISTS(SELECT 1 FROM teacher_availabilities known WHERE known.teacher_id=person.id)`;

/** Grado de certeza del candidato, en orden de prioridad al listar. */
export type CandidateAvailability = 'COVERS' | 'UNREGISTERED' | 'OUTSIDE';

/**
 * Jornada adelantada: nadie registra disponibilidad para dictar el domingo, así que solo ordena
 * a los candidatos; lo que se exige es que no tengan cruces.
 */
function advancedSql(date: string, academicDate?: string | null) {
  if (academicDate) return Prisma.sql`${academicDate !== date}::boolean`;
  if (new Date(date).getUTCDay() !== 0) return Prisma.sql`false`;
  return Prisma.sql`(${availabilityWeekday(date)})::text<>'SUNDAY'`;
}

/**
 * Cada condición de disponibilidad como expresión booleana con nombre. La validación las
 * combina y el diagnóstico las evalúa por separado, así ambos usan exactamente la misma lógica.
 * SQL aliases person/u are fixed, never user identifiers.
 */
export function teacherAvailabilityConditions(
  date: string,
  blocks: Interval[],
  courseId: number | null,
  excludeRecords: number[] = [],
  /** Academic date of a Part executed in advance (Sunday); null for regular days. */
  academicDate?: string | null,
) {
  const json = JSON.stringify(blocks),
    weekday = weekdays[new Date(date).getUTCDay()],
    day = availabilityWeekday(date, academicDate);
  const scheduleConflict = Prisma.sql`FROM schedules s JOIN hour_sessions h ON h.id=s.hour_session_id JOIN classes cl ON cl.id=s.class_id CROSS JOIN jsonb_array_elements(${json}::jsonb) b
      WHERE s.teacher_id=person.id AND s.weekday::text IN (${weekday},${day})
      AND (EXTRACT(HOUR FROM h.start_time)*60+EXTRACT(MINUTE FROM h.start_time))<(b->>'endMinute')::int
      AND (EXTRACT(HOUR FROM h.end_time)*60+EXTRACT(MINUTE FROM h.end_time))>(b->>'startMinute')::int`;
  const covers = Prisma.sql`NOT EXISTS(SELECT 1 FROM jsonb_array_elements(${json}::jsonb) b WHERE NOT COALESCE((
      SELECT range_agg(int4range(a.start_minute,a.end_minute,'[)')) @> int4range((b->>'startMinute')::int,(b->>'endMinute')::int,'[)')
      FROM teacher_availabilities a WHERE a.teacher_id=person.id AND a.weekday::text=${day}),false))`;
  return {
    /** COVERS antes que UNREGISTERED y OUTSIDE (este último solo pasa en jornada adelantada). */
    availability: Prisma.sql`CASE WHEN ${covers} THEN 'COVERS' WHEN NOT ${availabilityRegisteredSql} THEN 'UNREGISTERED' ELSE 'OUTSIDE' END`,
    sameCourse: Prisma.sql`COALESCE(person.course_id=${courseId},false)`,
    busySchedule: Prisma.sql`EXISTS(SELECT 1 ${scheduleConflict})`,
    /** Salones del cruce, para explicar el rechazo. */
    conflictClasses: Prisma.sql`(SELECT string_agg(DISTINCT cl.name,', ') ${scheduleConflict})`,
    covered: Prisma.sql`(${advancedSql(date, academicDate)} OR NOT ${availabilityRegisteredSql} OR ${covers})`,
    /** Rangos registrados ese día ("16:00–18:10, 19:00–20:25"). */
    ranges: Prisma.sql`(SELECT string_agg(lpad((a.start_minute/60)::text,2,'0')||':'||lpad((a.start_minute%60)::text,2,'0')||'–'||lpad((a.end_minute/60)::text,2,'0')||':'||lpad((a.end_minute%60)::text,2,'0'),', ' ORDER BY a.start_minute)
      FROM teacher_availabilities a WHERE a.teacher_id=person.id AND a.weekday::text=${day})`,
    busyCoverage: Prisma.sql`EXISTS(SELECT 1 FROM session_coverages c JOIN class_session_records r ON r.id=c.record_id CROSS JOIN jsonb_array_elements(${json}::jsonb) b
      WHERE c.teacher_id=person.id AND c.status='AUTHORIZED' AND r.deleted_at IS NULL AND r.date=${new Date(date)}::date AND NOT(r.id=ANY(${excludeRecords}::int[]))
      AND r.scheduled_start<(b->>'end')::timestamptz AND r.scheduled_end>(b->>'start')::timestamptz)`,
    busyPart: Prisma.sql`EXISTS(SELECT 1 FROM class_session_records r CROSS JOIN jsonb_array_elements(${json}::jsonb) b
      WHERE r.effective_teacher_id=person.id AND r.deleted_at IS NULL AND r.date=${new Date(date)}::date AND NOT(r.id=ANY(${excludeRecords}::int[]))
      AND COALESCE(r.actual_start,r.scheduled_start)<(b->>'end')::timestamptz AND COALESCE(r.actual_end,r.scheduled_end)>(b->>'start')::timestamptz)`,
    busyRequest: Prisma.sql`EXISTS(SELECT 1 FROM replacement_requests req CROSS JOIN jsonb_array_elements(req.blocks) rb CROSS JOIN jsonb_array_elements(${json}::jsonb) b
      WHERE req.status='APPROVED' AND req.replacement_user_id=u.id AND req.date=${new Date(date)}::date
      AND (rb->>'start')::timestamptz<(b->>'end')::timestamptz AND (rb->>'end')::timestamptz>(b->>'start')::timestamptz)`,
  };
}

/** Shared by documentary requests and in-Part proposals. */
export function teacherAvailabilitySql(
  date: string,
  blocks: Interval[],
  courseId: number | null,
  excludeRecords: number[] = [],
  academicDate?: string | null,
) {
  const c = teacherAvailabilityConditions(
    date,
    blocks,
    courseId,
    excludeRecords,
    academicDate,
  );
  return Prisma.sql`AND ${c.sameCourse} AND NOT ${c.busySchedule} AND ${c.covered}
    AND NOT ${c.busyCoverage} AND NOT ${c.busyPart} AND NOT ${c.busyRequest}`;
}

export async function assertPartTeacherAvailable(
  tx: SessionTx,
  record: ClassSessionRecord,
  teacherId: string,
  omitOtherScheduleDetails = true,
) {
  await tx.$queryRaw`SELECT id FROM teachers WHERE id=${teacherId}::uuid FOR UPDATE`;
  const minutes = (instant: Date) => {
    const d = new Date(+instant - 5 * 3600000);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  };
  const blocks = [
    {
      start: record.scheduledStart.toISOString(),
      end: record.scheduledEnd.toISOString(),
      startMinute: minutes(record.scheduledStart),
      endMinute: minutes(record.scheduledEnd),
    },
  ];
  const date = record.date.toISOString().slice(0, 10),
    academic = record.academicDate?.toISOString().slice(0, 10) ?? null;
  const eligible = await tx.$queryRaw<
    { id: string }[]
  >`SELECT person.id FROM teachers person JOIN users u ON u.id=person.user_id
    WHERE person.id=${teacherId}::uuid AND u.is_active AND u.role='profesor'
    ${teacherAvailabilitySql(date, blocks, record.courseId, [record.id], academic)}`;
  if (eligible.length) return;
  // Solo al rechazar: evalúa cada condición por separado para decir cuál falla.
  const c = teacherAvailabilityConditions(
    date,
    blocks,
    record.courseId,
    [record.id],
    academic,
  );
  const [diagnosis] = await tx.$queryRaw<TeacherAvailabilityDiagnosis[]>`
    SELECT u.is_active AS active, u.role::text AS role, tc.name AS "teacherCourse", rc.name AS "recordCourse",
      ${c.sameCourse} AS "sameCourse", ${c.covered} AS covered, ${c.ranges} AS ranges,
      ${c.busySchedule} AS "busySchedule", ${c.conflictClasses} AS "conflictClasses",
      ${c.busyCoverage} AS "busyCoverage", ${c.busyPart} AS "busyPart", ${c.busyRequest} AS "busyRequest"
    FROM teachers person JOIN users u ON u.id=person.user_id
    LEFT JOIN courses tc ON tc.id=person.course_id LEFT JOIN courses rc ON rc.id=${record.courseId}
    WHERE person.id=${teacherId}::uuid`;
  throw new BadRequestException(
    explainTeacherUnavailable(diagnosis, {
      dayLabel: dayLabel(academic ?? date),
      start: hhmm(blocks[0].startMinute),
      end: hhmm(blocks[0].endMinute),
      advanced: Boolean(academic && academic !== date),
      omitOtherScheduleDetails,
    }),
  );
}
