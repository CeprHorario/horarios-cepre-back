import { createHash } from 'node:crypto';
import { SessionActor, SessionTx } from './session.types';
import { ClassSessionRecord } from '../../generated/prisma/client';

type Target = 'TEACHER' | 'TITULAR';

/** Texto de las observaciones dirigidas a una persona; '' si no hay. */
export function observationText(notes: unknown, target: Target) {
  return Array.isArray(notes)
    ? notes
        .filter(
          (o): o is { target: string; description: string } =>
            !!o &&
            typeof o === 'object' &&
            !Array.isArray(o) &&
            (o as { target?: unknown }).target === target &&
            typeof (o as { description?: unknown }).description === 'string',
        )
        .map((o) => o.description.trim())
        .sort()
        .join('\n')
    : '';
}

/**
 * Un antecedente por docente y parte; sus correcciones son eventos, no nuevas incidencias.
 * TEACHER es quien dicta el bloque (el reemplazante si existe); TITULAR, siempre el titular.
 */
export async function syncPartObservations(
  tx: SessionTx,
  actor: SessionActor,
  record: ClassSessionRecord,
  observations: unknown,
  now: Date,
) {
  if (observations === undefined) return;
  const warnings: string[] = [];
  for (const target of ['TEACHER', 'TITULAR'] as const) {
    const text = observationText(observations, target);
    if (text === observationText(record.structuredObservations, target))
      continue;
    const warning = await syncTarget(tx, actor, record, target, text, now);
    if (warning && !warnings.includes(warning)) warnings.push(warning);
  }
  return warnings.length ? warnings.join(' ') : undefined;
}

async function syncTarget(
  tx: SessionTx,
  actor: SessionActor,
  record: ClassSessionRecord,
  target: Target,
  text: string,
  now: Date,
) {
  let teacherId = record.titularTeacherId;
  if (target === 'TEACHER') {
    const coverage = await tx.sessionCoverage.findFirst({
      where: { recordId: record.id, kind: 'TEACHER', status: 'AUTHORIZED' },
      orderBy: { id: 'desc' },
    });
    teacherId =
      record.effectiveTeacherId ??
      coverage?.teacherId ??
      record.titularTeacherId;
  }
  if (!teacherId)
    return text
      ? 'Observaciones guardadas. No se vinculó un antecedente personal porque el bloque no tiene docente asignado.'
      : undefined;
  const teacher = await tx.teacher.findUnique({
    where: { id: teacherId },
    include: { user: { include: { userProfile: true } } },
  });
  const profile = teacher?.user.userProfile;
  if (!teacher || !profile?.dni || !/^\d{8}$/.test(profile.dni))
    return text
      ? 'Observaciones guardadas. Administración debe completar el DNI del docente para vincular su antecedente.'
      : undefined;
  // La clave de TEACHER no cambia: conserva los antecedentes ya vinculados.
  const h = createHash('sha256')
    .update(
      `PART_OBSERVATIONS${target === 'TITULAR' ? '_TITULAR' : ''}|${actor.schema}|${record.id}|${profile.dni}`,
    )
    .digest('hex');
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  const author = JSON.stringify({ ...actor, source: 'PART_OBSERVATIONS' });
  const name =
    [profile.firstName, profile.lastName].filter(Boolean).join(' ') ||
    teacher.user.email;
  let created = 0;
  if (text)
    created =
      await tx.$executeRaw`INSERT INTO public.person_incidences(id,subject_dni,subject_role,subject_account_id,subject_name,process_schema,record_id,class_id,title,description,occurred_at,actor,actor_id,actor_origin)
    VALUES(${id}::uuid,${profile.dni},'profesor',${teacher.userId}::uuid,${name},${actor.schema},${record.id},${record.classId}::uuid,${`Observaciones del parte #${record.id}`},${text},${now},${author}::jsonb,${actor.id}::uuid,${actor.origin}) ON CONFLICT(id) DO NOTHING`;
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM public.person_incidences WHERE id=${id}::uuid FOR UPDATE`;
  if (rows.length)
    await tx.$executeRaw`INSERT INTO public.person_incidence_events(incidence_id,action,actor,reason)
    VALUES(${id}::uuid,${created ? 'CREATED' : text ? 'OBSERVATIONS_UPDATED' : 'OBSERVATIONS_CLEARED'},${author}::jsonb,${text || 'Observaciones retiradas del parte; se conserva el antecedente original para revisión administrativa.'})`;
}
