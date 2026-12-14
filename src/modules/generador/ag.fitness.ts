import type { DatosAG } from './ag.constructor';
import type { BloqueGenerado, EvaluacionAG, PlanSalones } from './ag.types';
import { puntajesEfectivos } from './ag.scores';

/** Menor costo es mejor. Huecos se expresa en minutos, descontando el descanso. */
export function evaluarAptitud(
  datos: DatosAG,
  plan: PlanSalones,
  horarios: readonly BloqueGenerado[],
): EvaluacionAG {
  const scores = puntajesEfectivos(datos.instancia.docentes);
  const bestByCourse = new Map<number, number>();
  for (const teacher of datos.instancia.docentes)
    bestByCourse.set(
      teacher.cursoId,
      Math.max(bestByCourse.get(teacher.cursoId) ?? 0, scores.get(teacher.id)!),
    );
  let puntajeEvaluacion = 0;
  const loads = new Map<string, number>(),
    rooms = new Map<string, Set<string>>();
  const agendas = new Map<string, BloqueGenerado[]>();
  for (const block of horarios) {
    const keys = [`salon:${block.classId}:${block.weekday}`];
    if (block.teacherId) {
      const best = bestByCourse.get(block.cursoId) ?? 0;
      if (best > 0)
        puntajeEvaluacion += (best - (scores.get(block.teacherId) ?? 0)) / best;
      loads.set(block.teacherId, (loads.get(block.teacherId) ?? 0) + 1);
      const set = rooms.get(block.teacherId) ?? new Set<string>();
      set.add(block.classId);
      rooms.set(block.teacherId, set);
      keys.push(`docente:${block.teacherId}:${block.weekday}`);
    }
    for (const key of keys) {
      const list = agendas.get(key) ?? [];
      list.push(block);
      agendas.set(key, list);
    }
  }
  let cargaPareja = 0,
    huecos = 0;
  for (const course of datos.instancia.cursos) {
    const values = datos.instancia.docentes
      .filter(
        (teacher) =>
          teacher.cursoId === course.id &&
          teacher.maxBloques !== null &&
          teacher.maxBloques > 0,
      )
      .map((teacher) => loads.get(teacher.id) ?? 0);
    if (!values.length) continue;
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    cargaPareja +=
      values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
      values.length;
  }
  for (const agenda of agendas.values()) {
    const blocks = [...agenda].sort((a, b) => a.startMinute - b.startMinute);
    for (let index = 1; index < blocks.length; index++)
      huecos += Math.max(
        0,
        blocks[index].startMinute -
          blocks[index - 1].endMinute -
          datos.instancia.proceso.minutosDescanso,
      );
  }
  const metricas = {
    puntajeEvaluacion,
    sinUbicar: plan.sinUbicar.reduce((sum, group) => sum + group.cantidad, 0),
    sinDocente: horarios.filter((block) => !block.teacherId).length,
    cargaPareja,
    huecos,
    salonesPorDocente: [...rooms.values()].reduce(
      (sum, set) => sum + Math.max(0, set.size - 1),
      0,
    ),
  };
  const costo = (Object.keys(metricas) as (keyof typeof metricas)[]).reduce(
    (sum, key) => sum + metricas[key] * datos.parametros.pesos[key],
    0,
  );
  return { costo, metricas };
}
