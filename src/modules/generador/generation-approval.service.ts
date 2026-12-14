import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  GeneracionesRepository,
  type GenerationRow,
  type ProposalRow,
} from './generaciones.repository';
import { InstanciaService } from './instancia.service';
import { huella, validarPropuesta } from './generation-proposal';
import type { SessionPrincipal } from '../class-session-records/session.types';
import { ForbiddenException } from '@nestjs/common';
import { Role } from '../auth/decorators/authorization.decorator';

export function exigirAdmin(principal: SessionPrincipal) {
  if (principal.role !== String(Role.ADMIN))
    throw new ForbiddenException(
      'Solo administración puede gestionar generaciones',
    );
}

@Injectable()
export class GenerationApprovalService {
  constructor(
    private readonly repo: GeneracionesRepository,
    private readonly instancias: InstanciaService,
  ) {}
  async aprobar(principal: SessionPrincipal, id: string) {
    exigirAdmin(principal);
    const schema = this.repo.schema();
    try {
      return await this.repo.tx(
        schema,
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${schema + ':generation-approval'}))`;
          const [run] = await tx.$queryRaw<
            GenerationRow[]
          >`SELECT * FROM generation_runs WHERE id=${id}::uuid FOR UPDATE`;
          if (!run)
            throw new NotFoundException(
              'Generación no encontrada en este proceso',
            );
          const response = (row: GenerationRow) => ({
            id: row.id,
            estado: row.status,
            aprobadoPor: row.approved_by,
            aprobadoEn: row.approved_at,
            horariosAplicados: row.applied_count,
          });
          if (run.status === 'APPROVED') return response(run);
          if (run.status !== 'COMPLETED')
            throw new ConflictException(
              'La generación aún no tiene una propuesta terminada',
            );
          const [proposal] = await tx.$queryRaw<
            ProposalRow[]
          >`SELECT * FROM proposals WHERE generation_run_id=${id}::uuid`;
          if (
            !proposal ||
            huella(proposal.result) !== proposal.result_sha256 ||
            huella(proposal.result.parametros) !== huella(run.parameters)
          )
            throw new ConflictException(
              'La propuesta no supera la verificación de integridad',
            );
          const current = await this.instancias.leer(tx, schema);
          if (huella(current) !== run.source_sha256)
            throw new ConflictException({
              code: 'GENERATION_SOURCE_CHANGED',
              message:
                'Los datos del proceso cambiaron. Genera una nueva propuesta antes de aprobar',
            });
          try {
            validarPropuesta(current, proposal.result);
          } catch (error) {
            throw new ConflictException(
              error instanceof Error ? error.message : 'Propuesta inválida',
            );
          }
          const days: Record<string, string> = {
            Lunes: 'MONDAY',
            Martes: 'TUESDAY',
            Miercoles: 'WEDNESDAY',
            Jueves: 'THURSDAY',
            Viernes: 'FRIDAY',
            Sabado: 'SATURDAY',
            Domingo: 'SUNDAY',
          };
          const payload = JSON.stringify(
            proposal.result.horarios.map((block) => ({
              class_id: block.classId,
              course_id: block.cursoId,
              hour_session_id: block.bloqueId,
              teacher_id: block.teacherId,
              weekday: days[block.weekday],
            })),
          );
          const [linked] = await tx.$queryRaw<
            { blocked: boolean }[]
          >`SELECT EXISTS(SELECT 1 FROM schedules s JOIN class_session_records rec ON rec.schedule_id=s.id WHERE NOT EXISTS(SELECT 1 FROM jsonb_to_recordset(${payload}::jsonb) AS p(class_id uuid,hour_session_id smallint,weekday text) WHERE p.class_id=s.class_id AND p.hour_session_id=s.hour_session_id AND p.weekday=s.weekday::text)) AS blocked`;
          if (linked.blocked)
            throw new ConflictException(
              'La propuesta eliminaría bloques vinculados a partes existentes',
            );
          // Todas las escrituras de schedules están dentro de esta única transacción de aprobación.
          await tx.$executeRaw`UPDATE schedules SET teacher_id=NULL WHERE teacher_id IS NOT NULL`;
          await tx.$executeRaw`DELETE FROM schedules s WHERE NOT EXISTS(SELECT 1 FROM jsonb_to_recordset(${payload}::jsonb) AS p(class_id uuid,hour_session_id smallint,weekday text) WHERE p.class_id=s.class_id AND p.hour_session_id=s.hour_session_id AND p.weekday=s.weekday::text)`;
          const changed =
            await tx.$executeRaw`INSERT INTO schedules(class_id,course_id,hour_session_id,teacher_id,weekday) SELECT p.class_id,p.course_id,p.hour_session_id,p.teacher_id,p.weekday::"Weekday" FROM jsonb_to_recordset(${payload}::jsonb) AS p(class_id uuid,course_id smallint,hour_session_id smallint,teacher_id uuid,weekday text) ON CONFLICT(class_id,weekday,hour_session_id) DO UPDATE SET course_id=EXCLUDED.course_id,teacher_id=EXCLUDED.teacher_id`;
          await tx.$executeRaw`UPDATE teachers t SET scheduled_hours=(SELECT count(*)::smallint FROM schedules s WHERE s.teacher_id=t.id),updated_at=now()`;
          const [approved] = await tx.$queryRaw<
            GenerationRow[]
          >`UPDATE generation_runs SET status='APPROVED',approved_by=${principal.userId}::uuid,approved_at=now(),applied_count=${changed} WHERE id=${id}::uuid RETURNING *`;
          return response(approved);
        },
        'Serializable',
      );
    } catch (error) {
      const failure = error as {
        code?: string;
        meta?: {
          code?: string;
          driverAdapterError?: {
            cause?: { code?: string; originalCode?: string };
          };
        };
      };
      const postgresCode =
        failure?.meta?.code ??
        failure?.meta?.driverAdapterError?.cause?.originalCode ??
        failure?.meta?.driverAdapterError?.cause?.code;
      if (
        failure?.code === 'P2034' ||
        ['40001', '40P01', '23503'].includes(postgresCode ?? '')
      )
        throw new ConflictException(
          'Los datos cambiaron concurrentemente. Actualiza la generación',
        );
      throw error;
    }
  }
}
