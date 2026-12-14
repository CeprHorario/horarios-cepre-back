import type { Instancia } from './instancia';
import { generarAG } from './ag.engine';
import { parametrosAG } from './ag.params';
import {
  prepararAG,
  construirSalones,
  cruzarPorSalon,
  mutarOrden,
} from './ag.constructor';
import { preferenciasIniciales, mutarPreferencias } from './ag.assignment';
import { evaluarAptitud } from './ag.fitness';
import { Aleatorio } from './ag.random';
import { evolucionar, torneo } from './ag.population';
import {
  hasClassroomConflict,
  hasTeacherConflict,
  isAvailable,
  exceedsMaxLoad,
} from './validations';
import type { OpcionesAG } from './ag.types';

const options: OpcionesAG = {
  semilla: 42,
  poblacion: 8,
  generacionesEtapa1: 8,
  generacionesEtapa2: 8,
  paciencia: 4,
  dias: ['Lunes'],
  respetarAsignaciones: false,
};
function fixture(): Instancia {
  return {
    proceso: {
      id: 1,
      schema: 'prueba',
      nombre: 'Prueba',
      anio: 2027,
      inicio: '2027-01-01',
      fin: '2027-04-01',
      minutosPorBloque: 40,
      minutosDescanso: 5,
    },
    cursos: [
      { id: 1, nombre: 'Curso A' },
      { id: 2, nombre: 'Curso B' },
    ],
    areas: [
      {
        id: 1,
        nombre: 'Área A',
        horasPorCurso: [
          { cursoId: 1, bloquesSemanales: 2 },
          { cursoId: 2, bloquesSemanales: 2 },
        ],
      },
    ],
    turnos: [
      {
        id: 1,
        nombre: 'T1',
        inicioMinuto: 480,
        finMinuto: 655,
        bloques: Array.from({ length: 4 }, (_, i) => ({
          id: i + 1,
          periodo: i + 1,
          startMinute: 480 + i * 45,
          endMinute: 520 + i * 45,
          minutos: 40,
        })),
      },
    ],
    salones: ['a', 'b'].map((id) => ({
      id,
      nombre: id,
      sedeId: 1,
      areaId: 1,
      turnoId: 1,
      capacidad: 100,
    })),
    docentes: [1, 2].flatMap((cursoId) =>
      ['a', 'b'].map((id) => ({
        id: `${cursoId}-${id}`,
        nombre: id,
        cursoId,
        jobStatus: 'PartTime' as const,
        isCoordinator: false,
        puntaje_evaluacion: null,
        maxBloques: 4,
        bloquesAsignados: 0,
        disponibilidad: [{ weekday: 'Lunes', startMinute: 0, endMinute: 1440 }],
      })),
    ),
    horarios: [],
  };
}

describe('AG de dos etapas', () => {
  it('mantiene un único docente para todos los grupos del curso en un salón', () => {
    const base = fixture();
    const input: Instancia = {
      ...base,
      salones: [base.salones[0]],
      areas: [
        {
          ...base.areas[0],
          horasPorCurso: [{ cursoId: 1, bloquesSemanales: 4 }],
        },
      ],
      docentes: base.docentes
        .filter((teacher) => teacher.cursoId === 1)
        .map((teacher) => ({ ...teacher, maxBloques: 2 })),
    };
    const missing = generarAG(input, options);
    expect(missing.metricas.sinDocente).toBe(4);
    const complete = generarAG(
      {
        ...input,
        docentes: input.docentes.map((teacher) => ({
          ...teacher,
          maxBloques: 4,
        })),
      },
      options,
    );
    expect(complete.factible).toBe(true);
    expect(
      new Set(complete.horarios.map((block) => block.teacherId)).size,
    ).toBe(1);
  });
  it('cubre la demanda con grupos dobles y docentes del curso sin violar restricciones', () => {
    const input = fixture(),
      result = generarAG(input, options);
    expect(result.factible).toBe(true);
    expect(result.horarios).toHaveLength(8);
    expect(hasTeacherConflict(result.horarios, [])).toBe(false);
    expect(hasClassroomConflict(result.horarios, [])).toBe(false);
    for (const room of input.salones)
      for (const course of input.cursos)
        expect(
          result.horarios.filter(
            (block) => block.classId === room.id && block.cursoId === course.id,
          ),
        ).toHaveLength(2);
    for (const teacher of input.docentes) {
      const blocks = result.horarios.filter(
        (block) => block.teacherId === teacher.id,
      );
      expect(blocks.every((block) => block.cursoId === teacher.cursoId)).toBe(
        true,
      );
      expect(isAvailable(teacher.disponibilidad, blocks)).toBe(true);
      expect(exceedsMaxLoad(0, blocks.length, teacher.maxBloques)).toBe(false);
    }
    for (const id of new Set(result.horarios.map((block) => block.grupoId))) {
      const pair = result.horarios.filter((block) => block.grupoId === id);
      expect(pair).toHaveLength(2);
      expect(pair[1].bloqueId).toBe(pair[0].bloqueId + 1);
      expect(pair[0].weekday).toBe(pair[1].weekday);
      expect(pair[0].teacherId).toBe(pair[1].teacherId);
    }
  });

  it('misma semilla produce el mismo resultado completo y no modifica la instancia', () => {
    const input = fixture(),
      before = structuredClone(input);
    expect(generarAG(input, { ...options, semilla: 'repetible' })).toEqual(
      generarAG(input, { ...options, semilla: 'repetible' }),
    );
    expect(input).toEqual(before);
  });

  it('usa el orden de cursos para encontrar huecos cubribles por disponibilidad', () => {
    const base = fixture();
    const input: Instancia = {
      ...base,
      salones: [base.salones[0]],
      areas: [
        {
          ...base.areas[0],
          horasPorCurso: [...base.areas[0].horasPorCurso].reverse(),
        },
      ],
      docentes: [
        {
          ...base.docentes[0],
          disponibilidad: [
            { weekday: 'Lunes', startMinute: 480, endMinute: 565 },
          ],
        },
        {
          ...base.docentes[2],
          disponibilidad: [
            { weekday: 'Lunes', startMinute: 570, endMinute: 655 },
          ],
        },
      ],
    };
    const result = generarAG(input, options);
    expect(result.factible).toBe(true);
    expect(
      result.horarios
        .filter((block) => block.cursoId === 1)
        .every((block) => block.startMinute < 570),
    ).toBe(true);
  });

  it('conserva el bloque simple restante de una carga impar', () => {
    const base = fixture();
    const input = {
      ...base,
      salones: [base.salones[0]],
      areas: [
        {
          ...base.areas[0],
          horasPorCurso: [{ cursoId: 1, bloquesSemanales: 3 }],
        },
      ],
    };
    const result = generarAG(input, options);
    expect(result.horarios).toHaveLength(3);
    expect(result.metricas.sinUbicar).toBe(0);
    const sizes = [
      ...new Set(result.horarios.map((block) => block.grupoId)),
    ].map(
      (id) => result.horarios.filter((block) => block.grupoId === id).length,
    );
    expect(sizes.sort()).toEqual([1, 2]);
  });

  it('reporta demanda sin ubicar y no crea grupos dobles atravesando huecos', () => {
    const base = fixture();
    const input = {
      ...base,
      salones: [base.salones[0]],
      turnos: [
        {
          ...base.turnos[0],
          bloques: [base.turnos[0].bloques[0], base.turnos[0].bloques[2]],
        },
      ],
    };
    const result = generarAG(input, options);
    expect(result.factible).toBe(false);
    expect(result.horarios).toEqual([]);
    expect(result.metricas.sinUbicar).toBe(4);
    expect(result.diagnosticos).toEqual([
      {
        codigo: 'DEMANDA_SUPERA_CAPACIDAD',
        salonId: 'a',
        demanda: 4,
        capacidadSemanal: 2,
      },
    ]);
    expect(result.costo).toBe(4 * result.parametros.pesos.sinUbicar);
    expect(result.pendientes.every((item) => item.motivo === 'SIN_HUECO')).toBe(
      true,
    );
  });

  it('reporta falta de docentes sin asignar fuera de disponibilidad ni exceder carga', () => {
    const base = fixture();
    const input = {
      ...base,
      docentes: base.docentes.map((teacher) => ({ ...teacher, maxBloques: 1 })),
    };
    const result = generarAG(input, options);
    expect(result.metricas.sinDocente).toBe(8);
    expect(result.factible).toBe(false);
    expect(result.horarios.every((block) => block.teacherId === null)).toBe(
      true,
    );
    expect(
      result.pendientes.every(
        (item) => item.motivo === 'SIN_DOCENTE_COMPATIBLE',
      ),
    ).toBe(true);
  });

  it.each([
    [1, 7, 2, 1],
    [2, 7, 3, 1],
  ])(
    'detecta el bloque compartido T%s/%s = T%s/%s en etapa docente',
    (a, pa, b, pb) => {
      const base = fixture();
      const slot = { startMinute: 720, endMinute: 760, minutos: 40 };
      const input: Instancia = {
        ...base,
        areas: [
          {
            ...base.areas[0],
            horasPorCurso: [{ cursoId: 1, bloquesSemanales: 1 }],
          },
        ],
        salones: base.salones.map((room, i) => ({
          ...room,
          turnoId: i ? b : a,
        })),
        turnos: [
          {
            id: a,
            nombre: 'A',
            inicioMinuto: 720,
            finMinuto: 760,
            bloques: [{ ...slot, id: 11, periodo: pa }],
          },
          {
            id: b,
            nombre: 'B',
            inicioMinuto: 720,
            finMinuto: 760,
            bloques: [{ ...slot, id: 22, periodo: pb }],
          },
        ],
        docentes: [base.docentes[0]],
      };
      const result = generarAG(input, options);
      expect(result.metricas.sinDocente).toBe(1);
      expect(result.horarios.filter((block) => block.teacherId)).toHaveLength(
        1,
      );
      expect(hasTeacherConflict(result.horarios, [])).toBe(false);
    },
  );

  it('respeta asignaciones existentes sin duplicar su carga; permite regeneración explícita', () => {
    const base = fixture();
    const slot = base.turnos[0].bloques[0];
    const fixed = {
      id: 10,
      classId: 'a',
      cursoId: 1,
      teacherId: '1-a',
      weekday: 'Lunes',
      bloqueId: slot.id,
      turnoId: 1,
      startMinute: slot.startMinute,
      endMinute: slot.endMinute,
    };
    const input = {
      ...base,
      horarios: [fixed],
      docentes: base.docentes.map((teacher) => ({
        ...teacher,
        bloquesAsignados: 99,
      })),
    };
    const result = generarAG(input, { ...options, respetarAsignaciones: true });
    expect(result.horarios.find((block) => block.fijo)).toMatchObject({
      ...fixed,
      grupoId: 'fijo:10',
      fijo: true,
    });
    expect(result.horarios).toHaveLength(8);
    expect(hasTeacherConflict(result.horarios, [])).toBe(false);
    expect(generarAG(input, options).horarios.some((block) => block.fijo)).toBe(
      false,
    );
  });

  it('rechaza una asignación fija incompatible en vez de repararla silenciosamente', () => {
    const base = fixture();
    const input = {
      ...base,
      horarios: [
        {
          id: 1,
          classId: 'a',
          cursoId: 1,
          teacherId: 'inexistente',
          weekday: 'Lunes',
          bloqueId: 1,
          turnoId: 1,
          startMinute: 480,
          endMinute: 520,
        },
      ],
    };
    expect(() =>
      generarAG(input, { ...options, respetarAsignaciones: true }),
    ).toThrow('Asignación fija incompatible');
  });

  it('acepta una instancia sin salones y devuelve una propuesta vacía', () => {
    const result = generarAG({ ...fixture(), salones: [] }, options);
    expect(result.factible).toBe(true);
    expect(result.horarios).toEqual([]);
    expect(result.costo).toBe(0);
  });

  it('elitismo conserva una aptitud no creciente en ambas etapas', () => {
    const result = generarAG({ ...fixture(), docentes: [] }, options);
    for (const stage of Object.values(result.etapas))
      stage.mejorCostoPorGeneracion.forEach((cost, index, list) => {
        if (index) expect(cost).toBeLessThanOrEqual(list[index - 1]);
      });
    expect(result.etapas.construccion.generaciones).toBeGreaterThan(0);
  });
});

describe('Operadores y aptitud', () => {
  it('el cruce hereda salones completos y no altera padres', () => {
    const a = { a: ['a1', 'a2'], b: ['b1', 'b2'] },
      b = { a: ['a2', 'a1'], b: ['b2', 'b1'] },
      before = structuredClone([a, b]);
    const child = cruzarPorSalon(a, b, new Aleatorio(1));
    expect([a.a, b.a]).toContainEqual(child.a);
    expect([a.b, b.b]).toContainEqual(child.b);
    expect([a, b]).toEqual(before);
    expect(child.a).not.toBe(a.a);
  });

  it('swap conserva las permutaciones de bloques y las prioridades del mismo curso', () => {
    const order = { a: ['1', '2', '3'] };
    expect(mutarOrden(order, new Aleatorio(2)).a.sort()).toEqual(
      [...order.a].sort(),
    );
    expect(order.a).toEqual(['1', '2', '3']);
    const datos = prepararAG(fixture(), parametrosAG(options)),
      plan = construirSalones(datos, datos.porSalon),
      genes = preferenciasIniciales(datos, plan);
    const mutation = mutarPreferencias(genes, new Aleatorio(2));
    for (const [room, groups] of Object.entries(genes))
      for (const [id, ids] of Object.entries(groups))
        expect([...mutation[room][id]].sort()).toEqual([...ids].sort());
  });

  it('torneo elige el mejor competidor muestreado y evolución respeta elitismo', () => {
    const population = [
      { genes: 9, costo: 9 },
      { genes: 1, costo: 1 },
    ];
    expect(torneo(population, 100, new Aleatorio(1))).toBe(1);
    const result = evolucionar(
      [1, 2, 3, 4],
      (value) => value,
      () => 100,
      (value) => value + 1,
      parametrosAG({ ...options, poblacion: 4, elitismo: 1, paciencia: 2 }),
      10,
      new Aleatorio(3),
    );
    expect(result.costo).toBe(1);
    expect(result.estadisticas.generaciones).toBe(2);
  });

  it('carga pareja, huecos y salones adicionales tienen penalización explícita', () => {
    const datos = prepararAG(fixture(), parametrosAG(options));
    const plan = construirSalones(datos, datos.porSalon);
    const blocks = plan.grupos.flatMap((group) =>
      group.bloques.map((block) => ({ ...block, teacherId: '1-a' })),
    );
    const fitness = evaluarAptitud(datos, plan, blocks);
    expect(fitness.metricas.cargaPareja).toBeGreaterThan(0);
    expect(fitness.metricas.salonesPorDocente).toBe(1);
    const gap = evaluarAptitud(datos, { ...plan, grupos: [] }, [
      { ...blocks[0], startMinute: 480, endMinute: 520 },
      { ...blocks[1], startMinute: 600, endMinute: 640 },
    ]);
    expect(gap.metricas.huecos).toBe(150); // 75 minutos de docente y 75 del salón.
  });

  it('el PRNG es reproducible y cada permutación conserva sus elementos', () => {
    const a = new Aleatorio('semilla'),
      b = new Aleatorio('semilla');
    expect(Array.from({ length: 10 }, () => a.siguiente())).toEqual(
      Array.from({ length: 10 }, () => b.siguiente()),
    );
    expect(new Aleatorio(1).mezclar([1, 2, 3]).sort()).toEqual([1, 2, 3]);
    expect(() => new Aleatorio(1).entero(0)).toThrow();
  });

  it.each([
    { poblacion: 1 },
    { probMutacion: 2 },
    { probCruce: -1 },
    { elitismo: 24 },
    { torneo: 1 },
    { semilla: NaN },
    { dias: ['Otro'] },
    { dias: ['Lunes', 'Lunes'] },
    { pesos: { sinDocente: 0 } },
    { generacionesEtapa1: Infinity },
    { poblacion: 200, generacionesEtapa1: 1000, generacionesEtapa2: 1000 },
  ])('rechaza parámetros inválidos %j', (invalid) => {
    expect(() => parametrosAG(invalid)).toThrow();
  });
});
