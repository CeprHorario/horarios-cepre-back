import { createHash } from 'node:crypto';
import type { Instancia } from './instancia';
import type { BloqueGenerado, ResultadoAG } from './ag.types';
import { parametrosAG } from './ag.params';
import { prepararAG } from './ag.constructor';
import {
  exceedsMaxLoad,
  hasClassroomConflict,
  hasTeacherConflict,
  isAvailable,
} from './validations';

/** Canonicaliza claves de objetos, manteniendo el orden estable de las listas del snapshot. */
export function huella(value: unknown): string {
  const canonical = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === 'object')
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, canonical(value)]),
      );
    return item;
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

/** Defensa de aprobación: no confía únicamente en la bandera factible del worker. */
export function validarPropuesta(
  instancia: Instancia,
  propuesta: ResultadoAG,
): void {
  if (
    !propuesta.factible ||
    propuesta.metricas.sinUbicar ||
    propuesta.metricas.sinDocente ||
    propuesta.pendientes.length
  )
    throw new Error('La propuesta está incompleta y no puede aprobarse');
  const params = parametrosAG(propuesta.parametros);
  const datos = prepararAG(instancia, params);
  const rooms = new Map(instancia.salones.map((room) => [room.id, room]));
  const teachers = new Map(
    instancia.docentes.map((teacher) => [teacher.id, teacher]),
  );
  const byRoom = new Map<string, BloqueGenerado[]>(),
    byTeacher = new Map<string, BloqueGenerado[]>(),
    groups = new Map<string, BloqueGenerado[]>();
  const courseTeacher = new Map<string, string>();
  for (const block of propuesta.horarios) {
    const room = rooms.get(block.classId),
      teacher = block.teacherId ? teachers.get(block.teacherId) : undefined;
    const slot = instancia.turnos
      .find((shift) => shift.id === room?.turnoId)
      ?.bloques.find((slot) => slot.id === block.bloqueId);
    if (
      !room ||
      !teacher ||
      !slot ||
      teacher.cursoId !== block.cursoId ||
      room.turnoId !== block.turnoId ||
      !params.dias.includes(block.weekday) ||
      slot.startMinute !== block.startMinute ||
      slot.endMinute !== block.endMinute
    )
      throw new Error(
        'La propuesta contiene un bloque incompatible con el proceso',
      );
    const demand = instancia.areas
      .find((area) => area.id === room.areaId)
      ?.horasPorCurso.find((item) => item.cursoId === block.cursoId);
    if (!demand)
      throw new Error('La propuesta contiene un curso sin demanda en el área');
    const key = `${room.id}:${block.cursoId}`;
    if (courseTeacher.has(key) && courseTeacher.get(key) !== teacher.id)
      throw new Error('Varios docentes para el mismo curso del salón');
    courseTeacher.set(key, teacher.id);
    const roomBlocks = byRoom.get(room.id) ?? [];
    roomBlocks.push(block);
    byRoom.set(room.id, roomBlocks);
    const teacherBlocks = byTeacher.get(teacher.id) ?? [];
    teacherBlocks.push(block);
    byTeacher.set(teacher.id, teacherBlocks);
    if (!block.fijo) {
      const list = groups.get(block.grupoId) ?? [];
      list.push(block);
      groups.set(block.grupoId, list);
    } else if (
      !datos.fijos.some(
        (fixed) =>
          fixed.classId === block.classId &&
          fixed.bloqueId === block.bloqueId &&
          fixed.weekday === block.weekday &&
          fixed.cursoId === block.cursoId &&
          fixed.teacherId === block.teacherId,
      )
    )
      throw new Error('Bloque fijo ajeno a la instancia');
  }
  for (const blocks of byRoom.values())
    if (hasClassroomConflict(blocks, []))
      throw new Error('Cruce de salón en la propuesta');
  for (const [id, blocks] of byTeacher) {
    const teacher = teachers.get(id)!;
    if (
      hasTeacherConflict(blocks, []) ||
      !isAvailable(teacher.disponibilidad, blocks) ||
      exceedsMaxLoad(0, blocks.length, teacher.maxBloques)
    )
      throw new Error('Cruce, disponibilidad o carga docente inválida');
  }
  for (const room of instancia.salones)
    for (const demand of instancia.areas.find(
      (area) => area.id === room.areaId,
    )!.horasPorCurso)
      if (
        (byRoom.get(room.id) ?? []).filter(
          (block) => block.cursoId === demand.cursoId,
        ).length !== demand.bloquesSemanales
      )
        throw new Error(
          'La propuesta no cubre exactamente la demanda del salón',
        );
  for (const fixed of datos.fijos)
    if (
      !propuesta.horarios.some(
        (block) =>
          block.classId === fixed.classId &&
          block.bloqueId === fixed.bloqueId &&
          block.weekday === fixed.weekday &&
          block.cursoId === fixed.cursoId &&
          block.teacherId === fixed.teacherId,
      )
    )
      throw new Error('La propuesta altera una asignación fija');
  for (const blocks of groups.values()) {
    if (
      blocks.length < 1 ||
      blocks.length > 2 ||
      blocks.some(
        (block) =>
          block.classId !== blocks[0].classId ||
          block.cursoId !== blocks[0].cursoId ||
          block.weekday !== blocks[0].weekday,
      )
    )
      throw new Error('Grupo doble inválido');
    if (blocks.length === 2) {
      const sorted = [...blocks].sort((a, b) => a.startMinute - b.startMinute),
        shift = instancia.turnos.find((item) => item.id === sorted[0].turnoId)!;
      const a = shift.bloques.find((item) => item.id === sorted[0].bloqueId)!,
        b = shift.bloques.find((item) => item.id === sorted[1].bloqueId)!;
      if (
        b.periodo !== a.periodo + 1 ||
        b.startMinute - a.endMinute > instancia.proceso.minutosDescanso
      )
        throw new Error('Grupo doble no consecutivo');
    }
  }
}
