import type { Instancia } from './instancia';
import { parametrosAG } from './ag.params';
import { prepararAG, construirSalones } from './ag.constructor';
import { asignarDocentes, preferenciasIniciales } from './ag.assignment';
import { evaluarAptitud } from './ag.fitness';
import { puntajesEfectivos } from './ag.scores';

function fixture(): Instancia {
  return {
    proceso: {
      id: 1,
      schema: 'test',
      nombre: 'Test',
      anio: 2027,
      inicio: '2027-01-01',
      fin: '2027-04-01',
      minutosPorBloque: 40,
      minutosDescanso: 5,
    },
    cursos: [{ id: 1, nombre: 'Curso' }],
    areas: [
      {
        id: 1,
        nombre: 'Área',
        horasPorCurso: [{ cursoId: 1, bloquesSemanales: 2 }],
      },
    ],
    turnos: [
      {
        id: 1,
        nombre: 'T1',
        inicioMinuto: 480,
        finMinuto: 565,
        bloques: [
          { id: 1, periodo: 1, startMinute: 480, endMinute: 520, minutos: 40 },
          { id: 2, periodo: 2, startMinute: 525, endMinute: 565, minutos: 40 },
        ],
      },
    ],
    salones: [
      { id: 'a', nombre: 'A', sedeId: 1, areaId: 1, turnoId: 1, capacidad: 30 },
    ],
    docentes: ['low', 'high'].map((id, index) => ({
      id,
      nombre: id,
      cursoId: 1,
      jobStatus: 'PartTime',
      isCoordinator: false,
      puntaje_evaluacion: 10 + index * 10,
      maxBloques: 10,
      bloquesAsignados: 0,
      disponibilidad: [{ weekday: 'Lunes', startMinute: 480, endMinute: 565 }],
    })),
    horarios: [],
  };
}
function context(input: Instancia, weight = 1) {
  const datos = prepararAG(
    input,
    parametrosAG({
      dias: ['Lunes'],
      respetarAsignaciones: false,
      pesos: { puntajeEvaluacion: weight },
    }),
  );
  const plan = construirSalones(datos, datos.porSalon);
  const genes = preferenciasIniciales(datos, plan);
  return { datos, plan, genes };
}
function chosen(input: Instancia) {
  const { datos, plan, genes } = context(input);
  return asignarDocentes(datos, plan, genes)[0].teacherId;
}
describe('Prioridades docentes y evaluación', () => {
  it('calcula promedio por curso excluyendo null, incluyendo cero y conservando decimales', () => {
    const base = fixture().docentes[0];
    const teachers = [
      { ...base, id: 'zero', puntaje_evaluacion: 0 },
      { ...base, id: 'decimal', puntaje_evaluacion: 17.125 },
      { ...base, id: 'unknown', puntaje_evaluacion: null },
      { ...base, id: 'other', cursoId: 2, puntaje_evaluacion: 100 },
      { ...base, id: 'empty', cursoId: 3, puntaje_evaluacion: null },
    ];
    const scores = puntajesEfectivos(teachers);
    expect(scores.get('unknown')).toBe(8.5625);
    expect(scores.get('empty')).toBe(0);
    expect(scores.get('decimal')).toBe(17.125);
    expect(teachers[2].puntaje_evaluacion).toBeNull();
  });
  it.each([NaN, Infinity, -1])('rechaza puntaje inválido %s', (score) => {
    expect(() =>
      puntajesEfectivos([
        { ...fixture().docentes[0], puntaje_evaluacion: score },
      ]),
    ).toThrow('Puntaje');
  });
  it('prefiere mayor puntaje aunque los genes propongan primero al otro docente', () => {
    expect(chosen(fixture())).toBe('high');
  });
  it('prefiere FullTime antes que puntaje y no favorece coordinadores por sí solos', () => {
    const base = fixture();
    expect(
      chosen({
        ...base,
        docentes: base.docentes.map((t, i) => ({
          ...t,
          jobStatus: i ? 'PartTime' : 'FullTime',
          isCoordinator: !!i,
        })),
      }),
    ).toBe('low');
  });
  it('excluye FullTime de mayor puntaje si no está disponible o supera la carga', () => {
    const base = fixture();
    for (const override of [{ disponibilidad: [] }, { maxBloques: 1 }])
      expect(
        chosen({
          ...base,
          docentes: [
            base.docentes[0],
            { ...base.docentes[1], jobStatus: 'FullTime', ...override },
          ],
        }),
      ).toBe('low');
  });
  it('usa el promedio del curso al comparar un docente sin nota', () => {
    const base = fixture();
    expect(
      chosen({
        ...base,
        docentes: [
          base.docentes[0],
          { ...base.docentes[1], puntaje_evaluacion: null },
        ],
      }),
    ).toBe('low');
  });
  it('a igual puntaje prefiere conservar el salón anterior', () => {
    const base = fixture();
    const input = {
      ...base,
      docentes: base.docentes.map((t) => ({ ...t, puntaje_evaluacion: 10 })),
      horarios: [
        {
          id: 1,
          classId: 'a',
          cursoId: 1,
          teacherId: 'high',
          weekday: 'Lunes',
          bloqueId: 1,
          turnoId: 1,
          startMinute: 480,
          endMinute: 520,
        },
      ],
    };
    expect(chosen(input)).toBe('high');
  });
  it('a igual puntaje y salón prefiere menor carga y evita cruces ya asignados', () => {
    const base = fixture();
    const { datos, plan, genes } = context({
      ...base,
      docentes: base.docentes.map((t) => ({ ...t, puntaje_evaluacion: 10 })),
    });
    const first = plan.grupos[0].bloques[0];
    plan.fijos.push({
      ...first,
      classId: 'b',
      teacherId: 'low',
      weekday: 'Martes',
      fijo: true,
    });
    expect(
      asignarDocentes(datos, plan, genes).find((b) => b.classId === 'a')
        ?.teacherId,
    ).toBe('high');
    plan.fijos[0] = { ...plan.fijos[0], weekday: 'Lunes' };
    expect(
      asignarDocentes(datos, plan, genes)
        .filter((b) => b.classId === 'a')
        .every((b) => b.teacherId === 'high'),
    ).toBe(true);
  });
  it('premia puntaje con peso configurable sin costos negativos; peso 0 lo desactiva', () => {
    const { datos, plan } = context(fixture(), 3);
    const blocks = plan.grupos.flatMap((g) => g.bloques);
    const high = evaluarAptitud(
      datos,
      plan,
      blocks.map((b) => ({ ...b, teacherId: 'high' })),
    );
    const low = evaluarAptitud(
      datos,
      plan,
      blocks.map((b) => ({ ...b, teacherId: 'low' })),
    );
    expect(high.metricas.puntajeEvaluacion).toBe(0);
    expect(low.metricas.puntajeEvaluacion).toBe(1);
    expect(low.costo - high.costo).toBe(3);
    const disabled = {
      ...datos,
      parametros: {
        ...datos.parametros,
        pesos: { ...datos.parametros.pesos, puntajeEvaluacion: 0 },
      },
    };
    expect(
      evaluarAptitud(
        disabled,
        plan,
        blocks.map((b) => ({ ...b, teacherId: 'low' })),
      ).costo,
    ).toBe(high.costo);
    expect(() => parametrosAG({ pesos: { puntajeEvaluacion: -1 } })).toThrow(
      'Pesos',
    );
  });
});
