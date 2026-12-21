import { createHash } from 'node:crypto';
import { Prisma, type ClassSessionRecord } from '../../generated/prisma/client';
import { signalNotificationRecipients } from '../operations/notification-signal';
import { coverageDocumentGroups } from '../operations/coverage-work';
import type { SessionActor, SessionTx } from './session.types';

export interface NoticeRecipient {
  id: string;
  origin: string;
}
/** Resultado de abrir la incidencia del titular al registrar un RE. */
export type AbsenceResult =
  'CREATED' | 'UPDATED' | 'REQUESTED' | 'NO_DNI' | 'NO_TITULAR';

export const lima = (instant: Date) =>
  new Date(+instant - 5 * 3600000).toISOString().slice(11, 16);

/**
 * Fecha para personas, `dd/mm/aaaa`.
 * - `YYYY-MM-DD` o un `Date` a medianoche UTC (columna `date` de Prisma) se
 *   muestran tal cual, sin desplazar el día.
 * - Cualquier otro instante se convierte a hora de Lima (UTC−5, sin horario de verano).
 */
export function limaDate(value: Date | string): string {
  const pure =
    typeof value === 'string'
      ? /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/.exec(value)
      : null;
  if (pure) return `${pure[3]}/${pure[2]}/${pure[1]}`;
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(+date)) return '';
  const midnight =
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0;
  const [y, m, d] = new Date(+date - (midnight ? 0 : 5 * 3600000))
    .toISOString()
    .slice(0, 10)
    .split('-');
  return `${d}/${m}/${y}`;
}

/** "Salón · Curso · 3º y 4º bloque (09:30–10:55) · 21/12/2026" */
export function describeBlocks(
  records: Pick<
    ClassSessionRecord,
    'period' | 'snapshot' | 'scheduledStart' | 'scheduledEnd' | 'date'
  >[],
) {
  const sorted = [...records].sort((a, b) => a.period - b.period),
    first = sorted[0],
    last = sorted[sorted.length - 1],
    snapshot = (first.snapshot ?? {}) as {
      className?: string;
      course?: string;
    };
  const periods = sorted.map((r) => `${r.period}º`);
  const label =
    periods.length > 1
      ? `${periods.slice(0, -1).join(', ')} y ${periods[periods.length - 1]} bloque`
      : `${periods[0]} bloque`;
  return `${snapshot.className ?? 'Aula'} · ${snapshot.course ?? 'Curso'} · ${label} (${lima(first.scheduledStart)}–${lima(last.scheduledEnd)}) · ${limaDate(first.date)}`;
}

type CoverageDescription = Parameters<typeof describeBlocks>[0][number] &
  Partial<Pick<ClassSessionRecord, 'classId' | 'shiftId' | 'courseId'>>;

export function describeCoverage(records: CoverageDescription[]) {
  const groups = new Map<string, CoverageDescription[]>();
  for (const record of [...records].sort((a, b) => +a.scheduledStart - +b.scheduledStart)) {
    const key = `${record.classId}:${+record.date}:${record.shiftId}:${record.courseId}`;
    const blocks = groups.get(key) ?? [];
    blocks.push(record);
    groups.set(key, blocks);
  }
  return [...groups.values()].map(describeBlocks).join('; ');
}

export function absenceNote(result: AbsenceResult) {
  return {
    CREATED: 'Se abrió una incidencia al titular, pendiente de tu revisión.',
    UPDATED:
      'La incidencia del titular en esta jornada ya existía; se agregó este registro.',
    REQUESTED:
      'El titular ya tenía una solicitud en el sistema: no se abrió incidencia.',
    NO_DNI:
      'No se abrió la incidencia del titular porque su perfil no tiene un DNI válido.',
    NO_TITULAR: 'El bloque no tiene docente titular: no se abrió incidencia.',
  }[result];
}

/** ¿El titular avisó por el sistema? Los documentos posteriores a la cobertura no cuentan. */
export async function hasOpenRequest(
  tx: SessionTx,
  records: ClassSessionRecord[],
) {
  const [first] = records;
  if (!first.titularTeacherId) return false;
  const [row] = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM replacement_requests req JOIN teachers t ON t.user_id=req.subject_user_id
      WHERE t.id=${first.titularTeacherId}::uuid AND req.subject_role='profesor' AND req.date=${first.date}::date
        AND req.coverage_operation_id IS NULL AND req.status IN ('PENDING','ADMIN_PENDING','CHANGES','APPROVED')
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(req.blocks) b WHERE (b->>'classId')::uuid=${first.classId}::uuid
          AND (b->>'hourSessionId')::int=ANY(${records.map((r) => r.hourSessionId)}::int[]))) AS found`;
  return Boolean(row?.found);
}

type AbsenceKind = 'EMERGENCY_ABSENCE' | 'NO_TEACHER';
/** Una incidencia por docente, salón y jornada, aunque se registre bloque a bloque. */
export function absenceId(
  schema: string,
  record: ClassSessionRecord,
  kind: AbsenceKind = 'EMERGENCY_ABSENCE',
  teacherId = record.titularTeacherId,
) {
  const h = createHash('sha256')
    .update(
      `${kind}|${schema}|${record.date.toISOString().slice(0, 10)}|${record.classId}|${teacherId}`,
    )
    .digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function absenceEvent(
  tx: SessionTx,
  actor: SessionActor,
  id: string,
  action: string,
  reason: string,
  source = 'EMERGENCY_REPLACEMENT',
) {
  await tx.$executeRaw`INSERT INTO public.person_incidence_events(incidence_id,action,actor,reason)
    SELECT id,${action},${JSON.stringify({ ...actor, source })}::jsonb,${reason} FROM public.person_incidences WHERE id=${id}::uuid`;
}

/**
 * RE sin aviso del titular: incidencia abierta (por revisar), nunca una falta confirmada.
 * Administración la resuelve si después se presenta el sustento.
 */
export async function openTitularAbsence(
  tx: SessionTx,
  actor: SessionActor,
  records: ClassSessionRecord[],
  replacementName: string,
  reason: string,
  now: Date,
): Promise<AbsenceResult> {
  const [first] = records;
  if (!first.titularTeacherId) return 'NO_TITULAR';
  if (await hasOpenRequest(tx, records)) return 'REQUESTED';
  const teacher = await tx.teacher.findUnique({
    where: { id: first.titularTeacherId },
    include: { user: { include: { userProfile: true } } },
  });
  const profile = teacher?.user.userProfile;
  if (!teacher || !profile?.dni || !/^\d{8}$/.test(profile.dni))
    return 'NO_DNI';
  const id = absenceId(actor.schema, first),
    name =
      [profile.firstName, profile.lastName].filter(Boolean).join(' ') ||
      teacher.user.email,
    description = `No ingresó a dictar y no registró aviso en el sistema. ${describeBlocks(records)}. Reemplazo de emergencia: ${replacementName}. Motivo registrado: ${reason.trim()}`,
    author = JSON.stringify({ ...actor, source: 'EMERGENCY_REPLACEMENT' });
  const created =
    await tx.$executeRaw`INSERT INTO public.person_incidences(id,subject_dni,subject_role,subject_account_id,subject_name,process_schema,record_id,class_id,title,description,occurred_at,actor,actor_id,actor_origin)
    VALUES(${id}::uuid,${profile.dni},'profesor',${teacher.userId}::uuid,${name},${actor.schema},${first.id},${first.classId}::uuid,'Inasistencia sin aviso: reemplazo de emergencia',${description},${now},${author}::jsonb,${actor.id}::uuid,${actor.origin}) ON CONFLICT(id) DO NOTHING`;
  await absenceEvent(
    tx,
    actor,
    id,
    created ? 'CREATED' : 'EMERGENCY_ADDED',
    description,
  );
  return created ? 'CREATED' : 'UPDATED';
}

/** La historia es inmutable: revocar el RE deja constancia para que administración resuelva. */
export async function noteRevokedAbsence(
  tx: SessionTx,
  actor: SessionActor,
  record: ClassSessionRecord,
  reason: string,
) {
  await absenceEvent(
    tx,
    actor,
    absenceId(actor.schema, record),
    'EMERGENCY_REVOKED',
    `Se revocó el reemplazo de emergencia de ${describeBlocks([record])}. ${reason.trim()}`,
  );
}

export type NoTeacherResult = 'CREATED' | 'UPDATED' | 'NO_DNI' | 'NO_TITULAR';
export function noTeacherNote(result: NoTeacherResult) {
  return {
    CREATED: 'Se abrió una incidencia grave a su nombre para tu revisión.',
    UPDATED: 'Se agregó a la incidencia grave ya abierta en esta jornada.',
    NO_DNI:
      'No se abrió la incidencia porque su perfil no tiene un DNI válido.',
    NO_TITULAR: 'El bloque no tiene docente asignado: no se abrió incidencia.',
  }[result];
}

/**
 * SD: nadie dictó el bloque. Responde quien debía dictarlo: el reemplazante con cobertura activa
 * o, si no hay, el titular. Una solicitud en trámite no la evita, pero queda anotada.
 */
export async function openNoTeacher(
  tx: SessionTx,
  actor: SessionActor,
  record: ClassSessionRecord,
  reason: string | undefined,
  now: Date,
): Promise<{ result: NoTeacherResult; id: string; name: string | null }> {
  const coverage = await tx.sessionCoverage.findFirst({
    where: {
      recordId: record.id,
      kind: 'TEACHER',
      status: { in: ['PENDING', 'AUTHORIZED'] },
    },
  });
  const teacherId = coverage?.teacherId ?? record.titularTeacherId,
    id = absenceId(actor.schema, record, 'NO_TEACHER', teacherId);
  if (!teacherId) return { result: 'NO_TITULAR', id, name: null };
  const teacher = await tx.teacher.findUniqueOrThrow({
      where: { id: teacherId },
      include: { user: { include: { userProfile: true } } },
    }),
    profile = teacher.user.userProfile,
    name =
      [profile?.firstName, profile?.lastName].filter(Boolean).join(' ') ||
      teacher.user.email;
  if (!profile?.dni || !/^\d{8}$/.test(profile.dni))
    return { result: 'NO_DNI', id, name };
  const requested = !coverage && (await hasOpenRequest(tx, [record])),
    description = `La clase no se dictó. ${describeBlocks([record])}. ${
      coverage
        ? 'Debía cubrirla como reemplazante y no se presentó.'
        : requested
          ? 'Tiene una solicitud de reemplazo en trámite para este bloque.'
          : 'No registró aviso en el sistema.'
    }${reason?.trim() ? ` Motivo registrado: ${reason.trim()}` : ''}`,
    title = coverage
      ? 'Incidencia grave: el reemplazante no se presentó'
      : 'Incidencia grave: sin docente, clase no dictada',
    occurred = record.scheduledStart < now ? record.scheduledStart : now,
    author = JSON.stringify({ ...actor, source: 'NO_TEACHER' });
  const created =
    await tx.$executeRaw`INSERT INTO public.person_incidences(id,subject_dni,subject_role,subject_account_id,subject_name,process_schema,record_id,class_id,title,description,occurred_at,actor,actor_id,actor_origin)
    VALUES(${id}::uuid,${profile.dni},'profesor',${teacher.userId}::uuid,${name},${actor.schema},${record.id},${record.classId}::uuid,${title},${description},${occurred},${author}::jsonb,${actor.id}::uuid,${actor.origin}) ON CONFLICT(id) DO NOTHING`;
  await absenceEvent(
    tx,
    actor,
    id,
    created ? 'CREATED' : 'NO_TEACHER_ADDED',
    description,
    'NO_TEACHER',
  );
  return { result: created ? 'CREATED' : 'UPDATED', id, name };
}

/** Corregir un SD no borra la incidencia: deja constancia para que administración la resuelva. */
export async function noteCorrectedNoTeacher(
  tx: SessionTx,
  actor: SessionActor,
  record: ClassSessionRecord,
) {
  const coverages = await tx.sessionCoverage.findMany({
    where: { recordId: record.id, kind: 'TEACHER' },
    select: { teacherId: true },
  });
  for (const teacherId of new Set([
    record.titularTeacherId,
    ...coverages.map((c) => c.teacherId),
  ]))
    if (teacherId)
      await absenceEvent(
        tx,
        actor,
        absenceId(actor.schema, record, 'NO_TEACHER', teacherId),
        'NO_TEACHER_CORRECTED',
        `El parte ya no figura sin docente (ahora ${record.classState ?? 'sin registrar'}): ${describeBlocks([record])}.`,
        'NO_TEACHER',
      );
}

/** Administración y el supervisor del parte, sin avisar a quien hizo el registro. */
export async function followupRecipients(
  tx: SessionTx,
  actor: SessionActor,
  admins: NoticeRecipient[],
  supervisorId: string | null,
) {
  const supervisor = supervisorId
    ? await tx.supervisor.findUnique({
        where: { id: supervisorId },
        include: { users: true },
      })
    : null;
  return [
    ...admins,
    ...(supervisor?.users.isActive
      ? [{ id: supervisor.userId, origin: actor.schema }]
      : []),
  ].filter((r) => r.id !== actor.id || r.origin !== actor.origin);
}

export async function sendNotice(
  tx: SessionTx,
  schema: string,
  recipients: NoticeRecipient[],
  notice: { kind: string; title: string; message: string; dedupe: string },
) {
  const unique = [
    ...new Map(recipients.map((r) => [`${r.origin}:${r.id}`, r])).values(),
  ];
  if (!unique.length) return 0;
  const inserted =
    await tx.$executeRaw`INSERT INTO public.operation_notifications(recipient_id,recipient_origin,process_schema,kind,title,message,dedupe_key)
    SELECT x.id::uuid,x.origin,${schema},${notice.kind},${notice.title},${notice.message},${`${schema}:${notice.dedupe}`}
    FROM jsonb_to_recordset(${JSON.stringify(unique)}::jsonb) x(id text,origin text)
    ON CONFLICT(recipient_id,recipient_origin,dedupe_key) DO NOTHING`;
  await signalNotificationRecipients(tx, schema, unique);
  return inserted;
}

/** El reemplazo puede estar aprobado: el documento lo debe siempre el titular. */
export async function notifyDocumentPending(
  tx: SessionTx,
  schema: string,
  records: ClassSessionRecord[],
  operationId: string | null,
  status: 'PENDING' | 'AUTHORIZED',
) {
  if (!operationId || !records.length) return;
  const rows = await tx.$queryRaw<{ id: string; documentId: string; recordId: number }[]>`
    SELECT u.id,g.document_id AS "documentId",rec.id AS "recordId"
    FROM (${coverageDocumentGroups(Prisma.sql`cv.operation_id=${operationId}::uuid`)}) g
    JOIN session_coverages cv ON cv.id=g.id JOIN class_session_records rec ON rec.id=cv.record_id
    JOIN teachers t ON t.id=rec.titular_teacher_id JOIN users u ON u.id=t.user_id
    WHERE cv.kind='TEACHER' AND u.is_active AND rec.id=ANY(${records.map(r=>r.id)}::int[])
      AND NOT EXISTS(SELECT 1 FROM session_coverage_document_links link WHERE link.operation_id=g.document_id)`;
  for (const documentId of new Set(rows.map(row => row.documentId))) {
    const group = rows.filter(row => row.documentId === documentId);
    await sendNotice(tx, schema, [{ id: group[0].id, origin: schema }], {
      kind: 'part.replacement.document',
      title:
        status === 'AUTHORIZED'
          ? 'Reemplazo aprobado: falta adjuntar tu documento'
          : 'Te registraron un reemplazo: adjunta tu documento',
      message: `${describeBlocks(records.filter(record => group.some(row => row.recordId === record.id)))}. Preséntalo en Solicitudes, en «Documentos pendientes de tus reemplazos».`,
      dedupe: `coverage-document:${documentId}:${status}`,
    });
  }
}

/** Coberturas creadas al aplicar una solicitud aprobada: el flujo de solicitudes ya avisa. */
export async function isRequestCoverage(
  tx: SessionTx,
  operationId: string | null,
) {
  if (!operationId) return false;
  const [row] = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM replacement_requests WHERE id=${operationId}::uuid) AS found`;
  return Boolean(row?.found);
}

export type ReplacementTeacherEvent =
  | 'PROPOSED'
  | 'ASSIGNED'
  | 'ASSIGNED_EMERGENCY'
  | 'AUTHORIZED'
  | 'REJECTED'
  | 'REVOKED';

const teacherNotice: Record<
  ReplacementTeacherEvent,
  { title: string; detail: string }
> = {
  PROPOSED: {
    title: 'Te propusieron como reemplazante (pendiente de aprobación)',
    detail: 'Cuando administración lo apruebe, la clase aparecerá en tu lista.',
  },
  ASSIGNED: { title: 'Te asignaron un reemplazo', detail: '' },
  ASSIGNED_EMERGENCY: {
    title: 'Te asignaron un reemplazo de emergencia',
    detail: '',
  },
  AUTHORIZED: { title: 'Reemplazo aprobado', detail: '' },
  REJECTED: {
    title: 'Reemplazo rechazado',
    detail: 'Ya no tienes que cubrir esta clase.',
  },
  REVOKED: {
    title: 'Reemplazo revocado',
    detail: 'Ya no tienes que cubrir esta clase.',
  },
};

/** Texto del aviso al reemplazante: solo datos estructurados, nunca motivos. */
export function replacementTeacherNotice(
  records: CoverageDescription[],
  event: ReplacementTeacherEvent,
) {
  const { title, detail } = teacherNotice[event];
  return {
    title,
    message: `${describeCoverage(records)}.${detail ? ` ${detail}` : ''} Revisa “Mis clases por reemplazo”.`,
  };
}

/** Creación (propuesta o asignación) por operación; resolución por cobertura. */
export function replacementTeacherDedupe(
  coverage: { id: number; operationId: string | null },
  event: ReplacementTeacherEvent,
) {
  const creation =
    event === 'PROPOSED' ||
    event === 'ASSIGNED' ||
    event === 'ASSIGNED_EMERGENCY';
  return creation && coverage.operationId
    ? `replacement-teacher:${coverage.operationId}:${event}`
    : `replacement-teacher:coverage:${coverage.id}:${event}`;
}

/**
 * Aviso al docente reemplazante de una cobertura del parte (H02).
 * - Destinatario: solo el `user_id` activo del docente de la cobertura.
 * - Las coberturas nacidas de una solicitud (`operation_id` = id de la solicitud) solo se avisan aquí
 *   si se rechazan o revocan desde el parte: aprobación y cancelación las avisa el flujo de solicitudes.
 * - Devuelve el número de avisos insertados (0 si ya existía o no hay destinatario).
 */
export async function notifyReplacementTeacher(
  tx: SessionTx,
  schema: string,
  records: ClassSessionRecord[],
  coverage: {
    id: number;
    kind?: string;
    teacherId: string | null;
    operationId: string | null;
  },
  event: ReplacementTeacherEvent,
) {
  if (!records.length || !coverage.teacherId) return 0;
  if (coverage.kind !== undefined && coverage.kind !== 'TEACHER') return 0;
  // El flujo de solicitudes avisa la aprobación y la cancelación; un rechazo o revocación hecho en el parte, no.
  if (event !== 'REVOKED' && event !== 'REJECTED' && (await isRequestCoverage(tx, coverage.operationId))) return 0;
  const people = await tx.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM teachers t JOIN users u ON u.id=t.user_id WHERE t.id=${coverage.teacherId}::uuid AND u.is_active`;
  return sendNotice(
    tx,
    schema,
    people.map(({ id }) => ({ id, origin: schema })),
    {
      kind: 'part.replacement.teacher',
      ...replacementTeacherNotice(records, event),
      dedupe: replacementTeacherDedupe(coverage, event),
    },
  );
}

export type DocumentPendingState = 'CLOSED' | 'ACTIVE_BLOCKS' | 'LINKED';

/**
 * Cierra «adjunta tu documento» del grupo cuando ya no hay nada que respaldar (H04):
 * ningún bloque del mismo documento sigue PENDING/AUTHORIZED y no hay documento enlazado.
 * - `CLOSED`: no queda documento por presentar (avisos resueltos y señalizados).
 * - `ACTIVE_BLOCKS`: otros bloques siguen activos; el documento los debe respaldar.
 * - `LINKED`: ya hay un documento presentado; no se toca ni su solicitud ni el aviso.
 */
export async function closeDocumentPending(
  tx: SessionTx,
  schema: string,
  operationId: string | null,
  documentId: string | undefined,
): Promise<DocumentPendingState> {
  if (!operationId || !documentId) return 'CLOSED';
  const [state] = await tx.$queryRaw<{ active: boolean; linked: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM (${coverageDocumentGroups(Prisma.sql`cv.operation_id=${operationId}::uuid`)}) g
      JOIN session_coverages cv ON cv.id=g.id JOIN class_session_records rec ON rec.id=cv.record_id
      WHERE g.document_id=${documentId}::uuid AND cv.status IN ('PENDING','AUTHORIZED') AND rec.deleted_at IS NULL) AS active,
      EXISTS(SELECT 1 FROM session_coverage_document_links WHERE operation_id=${documentId}::uuid) AS linked`;
  if (state?.linked) return 'LINKED';
  if (state?.active) return 'ACTIVE_BLOCKS';
  const keys = ['PENDING', 'AUTHORIZED'].map(
    (status) => `${schema}:coverage-document:${documentId}:${status}`,
  );
  const closed = await tx.$queryRaw<{ id: string; origin: string }[]>`
    UPDATE public.operation_notifications SET resolved_at=clock_timestamp()
    WHERE process_schema=${schema} AND kind='part.replacement.document' AND dedupe_key=ANY(${keys}::text[]) AND resolved_at IS NULL
    RETURNING recipient_id::text AS id,recipient_origin AS origin`;
  await signalNotificationRecipients(tx, schema, closed);
  return 'CLOSED';
}

/** Al resolverse una cobertura, su aviso de propuesta deja de estar pendiente para quienes debían decidir. */
export async function closeCoverageProposals(tx: SessionTx, schema: string, coverageIds: number[]) {
  if (!coverageIds.length) return;
  const keys = coverageIds.map((id) => `${schema}:part-coverage:${id}:proposed:PENDING`);
  const closed = await tx.$queryRaw<{ id: string; origin: string }[]>`
    UPDATE public.operation_notifications SET resolved_at=clock_timestamp()
    WHERE process_schema=${schema} AND kind='part.replacement.proposed' AND dedupe_key=ANY(${keys}::text[]) AND resolved_at IS NULL
    RETURNING recipient_id::text AS id,recipient_origin AS origin`;
  await signalNotificationRecipients(tx, schema, closed);
}

/** Rechazo o revocación de un bloque: aviso al titular, sin el motivo de administración (H04). */
export async function notifyTitularResolution(
  tx: SessionTx,
  schema: string,
  record: ClassSessionRecord,
  coverage: { id: number; operationId: string | null },
  status: 'REJECTED' | 'REVOKED',
  document: DocumentPendingState,
) {
  if (!record.titularTeacherId) return 0;
  if (await isRequestCoverage(tx, coverage.operationId)) return 0;
  const people = await tx.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM teachers t JOIN users u ON u.id=t.user_id WHERE t.id=${record.titularTeacherId}::uuid AND u.is_active`;
  const title =
    status === 'REJECTED' ? 'Reemplazo rechazado' : 'Reemplazo revocado';
  return sendNotice(
    tx,
    schema,
    people.map(({ id }) => ({ id, origin: schema })),
    {
      kind: 'part.replacement.resolved',
      title: `${title}: ${describeBlocks([record])}`,
      message: {
        CLOSED: 'Ya no necesitas adjuntar documento para este reemplazo.',
        ACTIVE_BLOCKS:
          'El documento sigue pendiente para los demás bloques del reemplazo.',
        LINKED:
          'Tu documento ya presentado sigue en Solicitudes; no necesitas hacer nada más aquí.',
      }[document],
      dedupe: `replacement-titular:coverage:${coverage.id}:${status}`,
    },
  );
}
