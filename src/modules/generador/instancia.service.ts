import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@database/prisma/prisma.service';
import { normalizeIntervals } from './intervals';
import type { Instancia } from './instancia';

interface ProcesoRow {
  id: number;
  name: string;
  description: string | null;
  year: number;
  started: Date;
  finished: Date;
  session_minutes: number;
  break_minutes: number;
}

const minute = (value: Date) =>
  value.getUTCHours() * 60 + value.getUTCMinutes();

@Injectable()
export class InstanciaService {
  constructor(private readonly prisma: PrismaService) {}

  /** Carga únicamente el proceso ya autorizado por el contexto de la petición. */
  async cargar(proceso?: string): Promise<Instancia> {
    const schema = this.prisma.getSchemaName();
    if (proceso !== undefined && proceso !== schema)
      throw new ForbiddenException(
        'El proceso solicitado no coincide con el contexto autorizado',
      );
    if (schema === 'core_schema')
      throw new BadRequestException(
        'Selecciona un proceso de admisión para cargar la instancia',
      );

    return this.prisma.getClient().$transaction(
      async (tx) => {
        // Defensa adicional: PostgreSQL impide cualquier escritura en este snapshot.
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const [metadata] = await tx.$queryRaw<ProcesoRow[]>`
        SELECT id,name,description,year,started,finished,session_minutes,break_minutes
        FROM public.admission_processes WHERE name=${schema}`;
        if (!metadata)
          throw new NotFoundException('Proceso de admisión no encontrado');

        const [salones, areas, turnos, cursos, docentes, horarios] =
          await Promise.all([
            tx.class.findMany({
              select: {
                id: true,
                name: true,
                idSede: true,
                areaId: true,
                shiftId: true,
                capacity: true,
              },
              orderBy: { id: 'asc' },
            }),
            tx.area.findMany({
              select: {
                id: true,
                name: true,
                areaCourseHours: {
                  select: { courseId: true, totalHours: true },
                  orderBy: { courseId: 'asc' },
                },
              },
              orderBy: { id: 'asc' },
            }),
            tx.shift.findMany({
              select: {
                id: true,
                name: true,
                startTime: true,
                endTime: true,
                hourSessions: {
                  select: {
                    id: true,
                    period: true,
                    startTime: true,
                    endTime: true,
                    durationMinutes: true,
                  },
                  orderBy: { period: 'asc' },
                },
              },
              orderBy: { id: 'asc' },
            }),
            tx.course.findMany({
              select: { id: true, name: true },
              orderBy: { id: 'asc' },
            }),
            tx.teacher.findMany({
              where: { user: { isActive: true } },
              select: {
                id: true,
                courseId: true,
                maxHours: true,
                user: {
                  select: {
                    userProfile: {
                      select: { firstName: true, lastName: true },
                    },
                  },
                },
                availabilities: {
                  select: { weekday: true, startMinute: true, endMinute: true },
                  orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }],
                },
              },
              orderBy: { id: 'asc' },
            }),
            tx.schedule.findMany({
              select: {
                id: true,
                classId: true,
                courseId: true,
                teacherId: true,
                weekday: true,
                hourSessionId: true,
                hourSession: {
                  select: { shiftId: true, startTime: true, endTime: true },
                },
              },
              orderBy: { id: 'asc' },
            }),
          ]);

        const cargas = new Map<string, number>();
        for (const horario of horarios) {
          if (horario.teacherId)
            cargas.set(
              horario.teacherId,
              (cargas.get(horario.teacherId) ?? 0) + 1,
            );
        }
        return {
          proceso: {
            id: metadata.id,
            schema: metadata.name,
            nombre: metadata.description ?? metadata.name,
            anio: metadata.year,
            inicio: metadata.started.toISOString().slice(0, 10),
            fin: metadata.finished.toISOString().slice(0, 10),
            minutosPorBloque: metadata.session_minutes,
            minutosDescanso: metadata.break_minutes,
          },
          cursos: cursos.map((curso) => ({ id: curso.id, nombre: curso.name })),
          areas: areas.map((area) => ({
            id: area.id,
            nombre: area.name,
            horasPorCurso: area.areaCourseHours.map((carga) => ({
              cursoId: carga.courseId,
              bloquesSemanales: carga.totalHours,
            })),
          })),
          turnos: turnos.map((turno) => ({
            id: turno.id,
            nombre: turno.name,
            inicioMinuto: turno.startTime ? minute(turno.startTime) : null,
            finMinuto: turno.endTime ? minute(turno.endTime) : null,
            bloques: turno.hourSessions.map((bloque) => ({
              id: bloque.id,
              periodo: bloque.period,
              startMinute: minute(bloque.startTime),
              endMinute: minute(bloque.endTime),
              minutos: bloque.durationMinutes,
            })),
          })),
          salones: salones.map((salon) => ({
            id: salon.id,
            nombre: salon.name,
            sedeId: salon.idSede,
            areaId: salon.areaId,
            turnoId: salon.shiftId,
            capacidad: salon.capacity,
          })),
          docentes: docentes.map((docente) => ({
            id: docente.id,
            nombre:
              [
                docente.user.userProfile?.firstName,
                docente.user.userProfile?.lastName,
              ]
                .filter(Boolean)
                .join(' ') || docente.id,
            cursoId: docente.courseId,
            maxBloques: docente.maxHours,
            bloquesAsignados: cargas.get(docente.id) ?? 0,
            disponibilidad: normalizeIntervals(docente.availabilities),
          })),
          horarios: horarios.map((horario) => ({
            id: horario.id,
            classId: horario.classId,
            cursoId: horario.courseId,
            teacherId: horario.teacherId,
            weekday: horario.weekday,
            bloqueId: horario.hourSessionId,
            turnoId: horario.hourSession.shiftId,
            startMinute: minute(horario.hourSession.startTime),
            endMinute: minute(horario.hourSession.endTime),
          })),
        };
      },
      { isolationLevel: 'RepeatableRead', maxWait: 5000, timeout: 30000 },
    );
  }
}
