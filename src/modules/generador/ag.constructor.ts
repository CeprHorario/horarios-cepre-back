import type { Instancia } from './instancia';
import type {
  BloqueGenerado,
  GrupoCurso,
  GrupoUbicado,
  OrdenSalones,
  ParametrosAG,
  PlanSalones,
} from './ag.types';
import {
  hasClassroomConflict,
  hasTeacherConflict,
  isAvailable,
  exceedsMaxLoad,
} from './validations';
import { DIAS_ACADEMICOS } from './ag.params';
import { Aleatorio } from './ag.random';

export interface DatosAG {
  instancia: Instancia;
  parametros: ParametrosAG;
  grupos: Map<string, GrupoCurso>;
  porSalon: OrdenSalones;
  fijos: BloqueGenerado[];
}
export function prepararAG(
  instancia: Instancia,
  parametros: ParametrosAG,
): DatosAG {
  const unique = (ids: readonly (string | number)[], label: string) => {
    if (new Set(ids).size !== ids.length)
      throw new Error(`IDs duplicados: ${label}`);
  };
  unique(
    instancia.salones.map((item) => item.id),
    'salones',
  );
  unique(
    instancia.areas.map((item) => item.id),
    'áreas',
  );
  unique(
    instancia.turnos.map((item) => item.id),
    'turnos',
  );
  unique(
    instancia.cursos.map((item) => item.id),
    'cursos',
  );
  unique(
    instancia.docentes.map((item) => item.id),
    'docentes',
  );
  const courses = new Set(instancia.cursos.map((course) => course.id));
  const range = (start: number, end: number) =>
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end <= 1440 &&
    start < end;
  if (
    !Number.isFinite(instancia.proceso.minutosDescanso) ||
    instancia.proceso.minutosDescanso < 0
  )
    throw new Error('Descanso inválido');
  for (const shift of instancia.turnos) {
    unique(
      shift.bloques.map((block) => block.id),
      'bloques del turno',
    );
    unique(
      shift.bloques.map((block) => block.periodo),
      'períodos del turno',
    );
    for (const block of shift.bloques)
      if (
        !range(block.startMinute, block.endMinute) ||
        !Number.isSafeInteger(block.periodo) ||
        block.periodo < 1
      )
        throw new Error('Bloque horario inválido');
  }
  for (const teacher of instancia.docentes) {
    if (!courses.has(teacher.cursoId))
      throw new Error('Curso docente inexistente');
    if (
      teacher.maxBloques !== null &&
      (!Number.isSafeInteger(teacher.maxBloques) || teacher.maxBloques < 0)
    )
      throw new Error('Carga máxima inválida');
    for (const interval of teacher.disponibilidad)
      if (
        !range(interval.startMinute, interval.endMinute) ||
        !(DIAS_ACADEMICOS as readonly string[]).includes(interval.weekday)
      )
        throw new Error('Disponibilidad inválida');
  }
  const fijos: BloqueGenerado[] = parametros.respetarAsignaciones
    ? instancia.horarios
        .filter((block) => block.teacherId)
        .map((block) => ({
          ...block,
          teacherId: block.teacherId!,
          grupoId: `fijo:${block.id}`,
          fijo: true,
        }))
    : [];
  for (const block of fijos) {
    const classroom = instancia.salones.find(
      (item) => item.id === block.classId,
    );
    const teacher = instancia.docentes.find(
      (item) => item.id === block.teacherId,
    );
    const slot = instancia.turnos
      .find((item) => item.id === classroom?.turnoId)
      ?.bloques.find((item) => item.id === block.bloqueId);
    if (
      !classroom ||
      !teacher ||
      teacher.cursoId !== block.cursoId ||
      !slot ||
      block.turnoId !== classroom.turnoId ||
      !parametros.dias.includes(block.weekday) ||
      slot.startMinute !== block.startMinute ||
      slot.endMinute !== block.endMinute
    )
      throw new Error(
        'Asignación fija incompatible con la instancia o los días seleccionados',
      );
    if (!isAvailable(teacher.disponibilidad, [block]))
      throw new Error('Asignación fija fuera de disponibilidad');
  }
  const fixedCourses = new Map<string, string>();
  for (const block of fijos) {
    const key = `${block.classId}:${block.cursoId}`;
    if (fixedCourses.has(key) && fixedCourses.get(key) !== block.teacherId)
      throw new Error('El curso del salón tiene varios docentes fijos');
    fixedCourses.set(key, block.teacherId!);
  }
  if (hasClassroomConflict(fijos, []) || hasTeacherConflict(fijos, []))
    throw new Error('Existen cruces en las asignaciones fijas');
  for (const teacher of instancia.docentes)
    if (
      exceedsMaxLoad(
        0,
        fijos.filter((block) => block.teacherId === teacher.id).length,
        teacher.maxBloques,
      ) &&
      fijos.some((block) => block.teacherId === teacher.id)
    )
      throw new Error('Asignación fija supera la carga máxima');
  const grupos = new Map<string, GrupoCurso>();
  const porSalon: OrdenSalones = Object.fromEntries(
    instancia.salones.map((salon) => [salon.id, []]),
  );
  let total = 0;
  for (const salon of instancia.salones) {
    const area = instancia.areas.find((item) => item.id === salon.areaId);
    if (!area || !instancia.turnos.some((item) => item.id === salon.turnoId))
      throw new Error('Área o turno del salón inexistente');
    unique(
      area.horasPorCurso.map((item) => item.cursoId),
      'demanda por curso',
    );
    for (const demand of area.horasPorCurso) {
      if (
        !courses.has(demand.cursoId) ||
        !Number.isSafeInteger(demand.bloquesSemanales) ||
        demand.bloquesSemanales < 0
      )
        throw new Error('Demanda de curso inválida');
      total += demand.bloquesSemanales;
      if (total > 100000)
        throw new Error('La instancia supera 100000 bloques de demanda');
      const fixed = fijos.filter(
        (block) =>
          block.classId === salon.id && block.cursoId === demand.cursoId,
      ).length;
      if (fixed > demand.bloquesSemanales)
        throw new Error('La asignación fija excede la demanda del curso');
      let remaining = demand.bloquesSemanales - fixed,
        index = 0;
      while (remaining > 0) {
        const group = {
          id: `${salon.id}:${demand.cursoId}:${index++}`,
          salonId: salon.id,
          cursoId: demand.cursoId,
          cantidad: Math.min(2, remaining),
        };
        grupos.set(group.id, group);
        porSalon[salon.id].push(group.id);
        remaining -= group.cantidad;
      }
    }
    if (
      fijos.some(
        (block) =>
          block.classId === salon.id &&
          !area.horasPorCurso.some(
            (demand) => demand.cursoId === block.cursoId,
          ),
      )
    )
      throw new Error('Curso fijo sin demanda configurada');
  }
  return { instancia, parametros, grupos, porSalon, fijos };
}

/** Constructor first-fit: coloca cada grupo en el primer hueco consecutivo libre. */
export function construirSalones(
  datos: DatosAG,
  orden: OrdenSalones,
): PlanSalones {
  const fijos = datos.fijos.map((block) => ({ ...block }));
  const grupos: GrupoUbicado[] = [],
    sinUbicar: GrupoCurso[] = [];
  for (const salon of datos.instancia.salones) {
    const shift = datos.instancia.turnos.find(
      (item) => item.id === salon.turnoId,
    )!;
    const slots = [...shift.bloques].sort((a, b) => a.periodo - b.periodo);
    const occupied = fijos.filter((block) => block.classId === salon.id);
    const genes = orden[salon.id];
    if (
      !genes ||
      genes.length !== datos.porSalon[salon.id].length ||
      new Set(genes).size !== genes.length ||
      genes.some((id) => !datos.porSalon[salon.id].includes(id))
    )
      throw new Error('Cromosoma de salón inválido');
    for (const id of genes) {
      const group = datos.grupos.get(id)!;
      let placed: BloqueGenerado[] | undefined;
      for (const day of datos.parametros.dias) {
        for (let index = 0; index <= slots.length - group.cantidad; index++) {
          const window = slots.slice(index, index + group.cantidad);
          if (
            window.some(
              (slot, i) =>
                i > 0 &&
                (slot.periodo !== window[i - 1].periodo + 1 ||
                  slot.startMinute < window[i - 1].endMinute ||
                  slot.startMinute - window[i - 1].endMinute >
                    datos.instancia.proceso.minutosDescanso),
            )
          )
            continue;
          const blocks = window.map((slot) => ({
            classId: salon.id,
            teacherId: null,
            cursoId: group.cursoId,
            bloqueId: slot.id,
            turnoId: salon.turnoId,
            weekday: day,
            startMinute: slot.startMinute,
            endMinute: slot.endMinute,
            grupoId: id,
            fijo: false,
          }));
          if (!hasClassroomConflict(blocks, occupied)) {
            placed = blocks;
            break;
          }
        }
        if (placed) break;
      }
      if (placed) {
        grupos.push({ ...group, bloques: placed });
        occupied.push(...placed);
      } else sinUbicar.push({ ...group });
    }
  }
  return { fijos, grupos, sinUbicar };
}

/** Cruce uniforme por salón: nunca corta una permutación ni mezcla cursos ajenos. */
export function cruzarPorSalon<T>(
  a: Record<string, T>,
  b: Record<string, T>,
  rng: Aleatorio,
): Record<string, T> {
  return Object.fromEntries(
    Object.keys(a).map((id) => [
      id,
      structuredClone(rng.siguiente() < 0.5 ? a[id] : b[id]),
    ]),
  );
}
export function mutarOrden(orden: OrdenSalones, rng: Aleatorio): OrdenSalones {
  const result = structuredClone(orden),
    eligible = Object.keys(result).filter((id) => result[id].length > 1);
  if (eligible.length) {
    const id = eligible[rng.entero(eligible.length)];
    result[id] = rng.swap(result[id]);
  }
  return result;
}
