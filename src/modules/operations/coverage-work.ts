import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { SessionTx } from '../class-session-records/session.types';
import { Prisma } from '../../generated/prisma/client';
import type { RequestContextDto } from './operations.dto';
import type { WorkBlock } from './operations.service';

/** Una operación puede tener varios documentos. El primer grupo conserva su UUID histórico.
 * Incluye el historial al derivar el grupo: resolver un bloque no cambia la identidad del documento.
 */
export function coverageDocumentGroups(filter = Prisma.sql`true`) {
  return Prisma.sql`
    SELECT id,operation_id,CASE WHEN anchor=first_id THEN operation_id ELSE
      overlay(overlay(md5('coverage-document:'||operation_id::text||':'||anchor::text)
        placing '8' from 13 for 1) placing 'a' from 17 for 1)::uuid END AS document_id
    FROM (
      SELECT cv.id,cv.operation_id,min(cv.id) OVER (PARTITION BY cv.operation_id) AS first_id,
        min(cv.id) OVER (PARTITION BY cv.operation_id,cv.kind,cv.mode,cv.teacher_id,cv.monitor_id,
          rec.date,rec.class_id,rec.shift_id,rec.supervisor_id,
          CASE WHEN cv.kind='TEACHER' THEN rec.course_id END,
          CASE WHEN cv.kind='TEACHER' THEN rec.titular_teacher_id ELSE rec.titular_monitor_id END) AS anchor
      FROM session_coverages cv JOIN class_session_records rec ON rec.id=cv.record_id
      WHERE cv.operation_id IS NOT NULL AND (${filter})
    ) grouped`;
}

export async function coverageDocumentGroup(tx: SessionTx, operationId: string, coverageId: number) {
  const [row] = await tx.$queryRaw<{ document_id: string }[]>`
    SELECT g.document_id FROM (${coverageDocumentGroups(Prisma.sql`cv.operation_id=${operationId}::uuid`)}) g
    WHERE g.id=${coverageId}`;
  return row?.document_id;
}

export async function lockCoverageDocument(tx: SessionTx, schema: string, documentId: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${schema + ':coverage-document:' + documentId.toLowerCase()},0))::text`;
}

export async function coverageWork(tx:SessionTx,subjectUserId:string,q:RequestContextDto,hours?:number[],lock=false) {
  // ponytail: derived IDs require scanning the history; persist the group if volume warrants an index.
  const rows=await tx.$queryRaw<{id:number;coverageId:number;classId:string;shiftId:number;supervisorId:string|null;courseId:number;date:Date;period:number;hourSessionId:number;start:Date;end:Date;kind:string;mode:string;status:string;classState:string|null;effectiveTeacherId:string|null;teacherId:string|null;subjectUserId:string|null;replacementUserId:string;name:string;course:string;areaId:number}[]>`
    WITH document_groups AS (${coverageDocumentGroups()})
    SELECT rec.id,cv.id AS "coverageId",rec.class_id AS "classId",rec.shift_id AS "shiftId",rec.supervisor_id AS "supervisorId",rec.course_id AS "courseId",rec.date,rec.period,rec.hour_session_id AS "hourSessionId",rec.scheduled_start AS start,rec.scheduled_end AS end,
      cv.kind,cv.mode,cv.status,rec.class_state AS "classState",rec.effective_teacher_id AS "effectiveTeacherId",cv.teacher_id AS "teacherId",
      CASE WHEN cv.kind='TEACHER' THEN titular_t.user_id ELSE titular_m.user_id END AS "subjectUserId",
      COALESCE(candidate_t.user_id,candidate_m.user_id) AS "replacementUserId",cl.name,co.name AS course,cl.area_id AS "areaId"
    FROM document_groups g JOIN session_coverages cv ON cv.id=g.id JOIN class_session_records rec ON rec.id=cv.record_id JOIN classes cl ON cl.id=rec.class_id JOIN courses co ON co.id=rec.course_id
    LEFT JOIN teachers titular_t ON titular_t.id=rec.titular_teacher_id LEFT JOIN monitors titular_m ON titular_m.id=rec.titular_monitor_id
    LEFT JOIN teachers candidate_t ON candidate_t.id=cv.teacher_id LEFT JOIN monitors candidate_m ON candidate_m.id=cv.monitor_id
    WHERE g.document_id=${q.coverageOperationId}::uuid AND cv.status IN ('PENDING','AUTHORIZED') AND rec.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM replacement_requests rr WHERE rr.id=g.operation_id)
    ORDER BY rec.id ${lock ? Prisma.sql`FOR UPDATE OF rec` : Prisma.empty}`;
  if(!rows.length)throw new NotFoundException('Cobertura pendiente de documento no encontrada');
  if(rows.some(r=>r.subjectUserId!==subjectUserId))throw new ForbiddenException('Solo el titular de esta cobertura puede presentar su documento');
  if (q.kind !== (rows[0].mode === 'EMERGENCY' ? 'EMERGENCY' : 'NORMAL'))
    throw new BadRequestException('El tipo de solicitud debe corresponder a la cobertura registrada en el parte');
  if(rows.some(r=>r.date.toISOString().slice(0,10)!==q.date||r.classId!==rows[0].classId)||q.classId&&q.classId!==rows[0].classId)throw new BadRequestException('La fecha y salón deben corresponder a la cobertura');
  rows.sort((a,b)=>+a.start-+b.start);
  const selected=hours?rows.filter(r=>hours.includes(r.hourSessionId)):rows;
  if(hours&&hours.length!==rows.length)throw new BadRequestException('El documento debe respaldar todos los bloques de esa cobertura registrada');
  if(!selected.length||hours&&selected.length!==hours.length)throw new BadRequestException('Los bloques no corresponden al reemplazo registrado');
  const minutes=(d:Date)=>{const v=new Date(+d-5*3600000);return v.getUTCHours()*60+v.getUTCMinutes();};
  const blocks:WorkBlock[]=selected.map(r=>({hourSessionId:r.hourSessionId,period:r.period,classId:r.classId,className:r.name,courseId:r.courseId,course:r.course,shiftId:r.shiftId,start:r.start.toISOString(),end:r.end.toISOString(),startMinute:minutes(r.start),endMinute:minutes(r.end)}));
  const total=await tx.classSessionRecord.count({where:{date:rows[0].date,classId:rows[0].classId,shiftId:rows[0].shiftId,deletedAt:null,...(rows[0].kind==='TEACHER'?{courseId:rows[0].courseId}:{})}});
  return {subjectRole:rows[0].kind==='TEACHER'?'profesor' as const:'monitor' as const,subjectUserId,classId:rows[0].classId,courseId:rows[0].courseId,shiftId:rows[0].shiftId,supervisorId:rows[0].supervisorId,areaId:rows[0].areaId,blocks,coverageOperationId:q.coverageOperationId,recordIds:selected.map(r=>r.id),replacementUserId:rows[0].replacementUserId,fullCoverage:rows.length===total,
    rows,
    needsPartAuthorization:rows.some(r=>r.status==='PENDING'&&(r.mode!=='PLANNED'||r.kind!=='TEACHER'||r.classState!=='RN'||r.effectiveTeacherId!==r.teacherId))};
}
