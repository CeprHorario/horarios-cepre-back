import type { Instancia } from './instancia';

/** Promedio no ponderado de docentes activos con nota del mismo curso.
 * No mezcla cursos ni convierte los null en cero al calcular el promedio.
 * Un curso sin notas usa 0 de forma neutral y determinista.
 */
export function puntajesEfectivos(
  docentes: Instancia['docentes'],
): Map<string, number> {
  const courses = new Map<number, { sum: number; count: number }>();
  for (const teacher of docentes) {
    if (teacher.puntaje_evaluacion == null) continue;
    const score = teacher.puntaje_evaluacion;
    if (!Number.isFinite(score) || score < 0)
      throw new Error('Puntaje de evaluación inválido');
    const course = courses.get(teacher.cursoId) ?? { sum: 0, count: 0 };
    course.sum += score;
    course.count++;
    courses.set(teacher.cursoId, course);
  }
  return new Map(
    docentes.map((teacher) => {
      const course = courses.get(teacher.cursoId);
      return [
        teacher.id,
        teacher.puntaje_evaluacion ?? (course ? course.sum / course.count : 0),
      ];
    }),
  );
}
