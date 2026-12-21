import { createHash } from 'node:crypto';
import type { ClassSessionRecord } from '../../generated/prisma/client';
import { signalNotificationRecipients } from '../operations/notification-signal';
import type { SessionActor, SessionTx } from './session.types';

export interface NoticeRecipient {
  id: string;
  origin: string;
}
/** Resultado de abrir la incidencia del titular al registrar un RE. */
export type AbsenceResult =
  'CREATED' | 'UPDATED' | 'REQUESTED' | 'NO_DNI' | 'NO_TITULAR';

const lima = (instant: Date) =>
  new Date(+instant - 5 * 3600000).toISOString().slice(11, 16);

/** "Salón · Curso · 3º y 4º bloque (09:30–10:55) · 2026-12-21" */
export function describeBlocks(records: ClassSessionRecord[]) {
  const sorted = [...records].sort((a, b) => a.period - b.period),
    first = sorted[0],
    last = sorted[sorted.length - 1],
    snapshot = first.snapshot as { className?: string; course?: string };
  const periods = sorted.map((r) => `${r.period}º`);
  const label =
    periods.length > 1
      ? `${periods.slice(0, -1).join(', ')} y ${periods[periods.length - 1]} bloque`
      : `${periods[0]} bloque`;
  return `${snapshot.className ?? 'Aula'} · ${snapshot.course ?? 'Curso'} · ${label} (${lima(first.scheduledStart)}–${lima(last.scheduledEnd)}) · ${first.date.toISOString().slice(0, 10)}`;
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

/** Una incidencia por titular, salón y jornada, aunque la emergencia se registre bloque a bloque. */
export function absenceId(schema: string, record: ClassSessionRecord) {
  const h = createHash('sha256')
    .update(
      `EMERGENCY_ABSENCE|${schema}|${record.date.toISOString().slice(0, 10)}|${record.classId}|${record.titularTeacherId}`,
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
) {
  await tx.$executeRaw`INSERT INTO public.person_incidence_events(incidence_id,action,actor,reason)
    SELECT id,${action},${JSON.stringify({ ...actor, source: 'EMERGENCY_REPLACEMENT' })}::jsonb,${reason} FROM public.person_incidences WHERE id=${id}::uuid`;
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

export async function sendNotice(
  tx: SessionTx,
  schema: string,
  recipients: NoticeRecipient[],
  notice: { kind: string; title: string; message: string; dedupe: string },
) {
  const unique = [
    ...new Map(recipients.map((r) => [`${r.origin}:${r.id}`, r])).values(),
  ];
  if (!unique.length) return;
  await tx.$executeRaw`INSERT INTO public.operation_notifications(recipient_id,recipient_origin,process_schema,kind,title,message,dedupe_key)
    SELECT x.id::uuid,x.origin,${schema},${notice.kind},${notice.title},${notice.message},${`${schema}:${notice.dedupe}`}
    FROM jsonb_to_recordset(${JSON.stringify(unique)}::jsonb) x(id text,origin text)
    ON CONFLICT(recipient_id,recipient_origin,dedupe_key) DO NOTHING`;
  await signalNotificationRecipients(tx, schema, unique);
}

/** El reemplazo puede estar aprobado: el documento lo debe siempre el titular. */
export async function notifyDocumentPending(
  tx: SessionTx,
  schema: string,
  records: ClassSessionRecord[],
  operationId: string | null,
  status: 'PENDING' | 'AUTHORIZED',
) {
  if (!operationId) return;
  const ids = [
    ...new Set(
      records
        .map((r) => r.titularTeacherId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (!ids.length) return;
  const people = await tx.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM teachers t JOIN users u ON u.id=t.user_id WHERE t.id=ANY(${ids}::uuid[]) AND u.is_active
      AND NOT EXISTS(SELECT 1 FROM session_coverage_document_links link WHERE link.operation_id=${operationId}::uuid)`;
  await sendNotice(
    tx,
    schema,
    people.map(({ id }) => ({ id, origin: schema })),
    {
      kind: 'part.replacement.document',
      title:
        status === 'AUTHORIZED'
          ? 'Reemplazo aprobado: falta adjuntar tu documento'
          : 'Te registraron un reemplazo: adjunta tu documento',
      message: `${describeBlocks(records)}. Preséntalo en Solicitudes, en «Documentos pendientes de tus reemplazos».`,
      dedupe: `coverage-document:${operationId}:${status}`,
    },
  );
}
