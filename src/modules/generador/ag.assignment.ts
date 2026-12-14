import type { DatosAG } from './ag.constructor';
import type {
  BloqueGenerado,
  GrupoUbicado,
  PlanSalones,
  PreferenciasDocentes,
} from './ag.types';
import { exceedsMaxLoad, hasTeacherConflict, isAvailable } from './validations';
import { Aleatorio } from './ag.random';
import { puntajesEfectivos } from './ag.scores';
type InstanciaTeacher = DatosAG['instancia']['docentes'][number];

function unidadesPorCurso(plan: PlanSalones): GrupoUbicado[] {
  const units = new Map<string, GrupoUbicado>();
  for (const group of plan.grupos) {
    const id = `${group.salonId}:curso:${group.cursoId}`;
    const unit = units.get(id) ?? { ...group, id, cantidad: 0, bloques: [] };
    unit.cantidad += group.cantidad;
    unit.bloques.push(...group.bloques);
    units.set(id, unit);
  }
  return [...units.values()];
}

export function preferenciasIniciales(
  datos: DatosAG,
  plan: PlanSalones,
  rng?: Aleatorio,
): PreferenciasDocentes {
  const units = unidadesPorCurso(plan);
  return Object.fromEntries(
    datos.instancia.salones.map((salon) => [
      salon.id,
      Object.fromEntries(
        units
          .filter((group) => group.salonId === salon.id)
          .map((group) => {
            const ids = datos.instancia.docentes
              .filter((teacher) => teacher.cursoId === group.cursoId)
              .map((teacher) => teacher.id);
            return [group.id, rng ? rng.mezclar(ids) : ids];
          }),
      ),
    ]),
  );
}

/** Etapa 2: un docente por curso/salón, para todos sus bloques semanales. */
export function asignarDocentes(
  datos: DatosAG,
  plan: PlanSalones,
  preferencias: PreferenciasDocentes,
): BloqueGenerado[] {
  const result = plan.fijos.map((block) => ({ ...block }));
  const occupied = new Map<string, BloqueGenerado[]>();
  const loads = new Map<string, number>();
  const fixedTeachers = new Map<string, string>();
  const scores = puntajesEfectivos(datos.instancia.docentes);
  const previousRooms = new Set(
    datos.instancia.horarios
      .filter((block) => block.teacherId)
      .map((block) => `${block.teacherId}:${block.classId}`),
  );
  for (const block of result)
    if (block.teacherId) {
      loads.set(block.teacherId, (loads.get(block.teacherId) ?? 0) + 1);
      const blocks = occupied.get(block.teacherId) ?? [];
      blocks.push(block);
      occupied.set(block.teacherId, blocks);
      fixedTeachers.set(`${block.classId}:${block.cursoId}`, block.teacherId);
    }
  const teachersByCourse = new Map<number, InstanciaTeacher[]>();
  for (const teacher of datos.instancia.docentes) {
    const list = teachersByCourse.get(teacher.cursoId) ?? [];
    list.push(teacher);
    teachersByCourse.set(teacher.cursoId, list);
  }
  const compatible = (group: GrupoUbicado) =>
    (teachersByCourse.get(group.cursoId) ?? []).filter(
      (teacher) =>
        teacher.cursoId === group.cursoId &&
        (!fixedTeachers.has(`${group.salonId}:${group.cursoId}`) ||
          fixedTeachers.get(`${group.salonId}:${group.cursoId}`) ===
            teacher.id) &&
        isAvailable(teacher.disponibilidad, group.bloques) &&
        !exceedsMaxLoad(
          loads.get(teacher.id) ?? 0,
          group.cantidad,
          teacher.maxBloques,
        ),
    );
  // Primero los grupos con menos candidatos; desempates estables por curso y orden constructor.
  const units = unidadesPorCurso(plan);
  const scarcity = new Map(
    units.map((group) => [group.id, compatible(group).length]),
  );
  const groups = [...units].sort(
    (a, b) =>
      a.cursoId - b.cursoId || scarcity.get(a.id)! - scarcity.get(b.id)!,
  );
  for (const group of groups) {
    const priorities = preferencias[group.salonId]?.[group.id] ?? [];
    const eligible = compatible(group);
    const sameRoom = (teacher: InstanciaTeacher) =>
      previousRooms.has(`${teacher.id}:${group.salonId}`) ||
      (occupied.get(teacher.id) ?? []).some(
        (block) => block.classId === group.salonId,
      );
    // Reparación determinista: una prioridad inválida nunca produce una asignación inválida.
    const ordered = eligible
      .filter(
        (teacher) =>
          !hasTeacherConflict(
            group.bloques.map((block) => ({ ...block, teacherId: teacher.id })),
            occupied.get(teacher.id) ?? [],
          ),
      )
      .sort((a, b) => {
        const left = priorities.indexOf(a.id),
          right = priorities.indexOf(b.id);
        return (
          Number(b.jobStatus === 'FullTime') -
            Number(a.jobStatus === 'FullTime') ||
          scores.get(b.id)! - scores.get(a.id)! ||
          Number(sameRoom(b)) - Number(sameRoom(a)) ||
          (loads.get(a.id) ?? 0) - (loads.get(b.id) ?? 0) ||
          (left < 0 ? Infinity : left) - (right < 0 ? Infinity : right) ||
          a.id.localeCompare(b.id)
        );
      });
    let assigned: BloqueGenerado[] | undefined;
    for (const teacher of ordered) {
      const proposed = group.bloques.map((block) => ({
        ...block,
        teacherId: teacher.id,
      }));
      if (!hasTeacherConflict(proposed, occupied.get(teacher.id) ?? [])) {
        assigned = proposed;
        loads.set(teacher.id, (loads.get(teacher.id) ?? 0) + group.cantidad);
        break;
      }
    }
    const blocks =
      assigned ?? group.bloques.map((block) => ({ ...block, teacherId: null }));
    result.push(...blocks);
    if (assigned) {
      const id = assigned[0].teacherId!;
      occupied.set(id, [...(occupied.get(id) ?? []), ...assigned]);
    }
  }
  return result;
}

export function mutarPreferencias(
  genes: PreferenciasDocentes,
  rng: Aleatorio,
): PreferenciasDocentes {
  const result = structuredClone(genes);
  const eligible = Object.entries(result).flatMap(([salon, groups]) =>
    Object.keys(groups)
      .filter((id) => groups[id].length > 1)
      .map((id) => ({ salon, id })),
  );
  if (eligible.length) {
    const { salon, id } = eligible[rng.entero(eligible.length)];
    result[salon][id] = rng.swap(result[salon][id]);
  }
  return result;
}
