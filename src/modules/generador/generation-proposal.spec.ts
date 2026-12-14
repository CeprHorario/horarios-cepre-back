import { huella, validarPropuesta } from './generation-proposal';
import { generarAG } from './ag.engine';
import type { Instancia } from './instancia';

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
      {
        id: 'a',
        nombre: 'A',
        sedeId: 1,
        areaId: 1,
        turnoId: 1,
        capacidad: 100,
      },
    ],
    docentes: [
      {
        id: 't',
        nombre: 'Docente',
        cursoId: 1,
        maxBloques: 2,
        jobStatus: 'PartTime',
        isCoordinator: false,
        puntaje_evaluacion: null,
        bloquesAsignados: 0,
        disponibilidad: [
          { weekday: 'Lunes', startMinute: 480, endMinute: 565 },
        ],
      },
    ],
    horarios: [],
  };
}
const options = {
  poblacion: 2,
  generacionesEtapa1: 0,
  generacionesEtapa2: 0,
  dias: ['Lunes'],
  respetarAsignaciones: false,
};
describe('Integridad y validación de propuestas', () => {
  it('la huella no depende del orden de las claves, pero sí del contenido', () => {
    expect(huella({ b: 2, a: 1 })).toBe(huella({ a: 1, b: 2 }));
    expect(huella({ a: 2 })).not.toBe(huella({ a: 1 }));
  });
  it('acepta una propuesta completa del motor', () => {
    const input = fixture();
    expect(() =>
      validarPropuesta(input, generarAG(input, options)),
    ).not.toThrow();
  });
  it('no confía en factible si hay un docente ajeno al proceso', () => {
    const input = fixture(),
      result = generarAG(input, options);
    result.horarios[0].teacherId = 'ajeno';
    expect(() => validarPropuesta(input, result)).toThrow('incompatible');
  });
  it('rechaza demanda incompleta aunque se manipulen sus métricas', () => {
    const input = fixture(),
      result = generarAG(input, options);
    result.horarios.pop();
    expect(() => validarPropuesta(input, result)).toThrow('demanda');
  });
  it('rechaza un cruce con distinto ID de bloque', () => {
    const base = fixture();
    const input = {
      ...base,
      turnos: [
        {
          ...base.turnos[0],
          bloques: [
            ...base.turnos[0].bloques,
            {
              id: 3,
              periodo: 3,
              startMinute: 500,
              endMinute: 540,
              minutos: 40,
            },
          ],
        },
      ],
    };
    const result = generarAG(base, options);
    Object.assign(result.horarios[1], {
      bloqueId: 3,
      startMinute: 500,
      endMinute: 540,
    });
    expect(() => validarPropuesta(input, result)).toThrow('Cruce');
  });
  it('revalida disponibilidad y máximos', () => {
    const input = fixture(),
      result = generarAG(input, options);
    expect(() =>
      validarPropuesta(
        { ...input, docentes: [{ ...input.docentes[0], maxBloques: 1 }] },
        result,
      ),
    ).toThrow('carga');
    expect(() =>
      validarPropuesta(
        { ...input, docentes: [{ ...input.docentes[0], disponibilidad: [] }] },
        result,
      ),
    ).toThrow('disponibilidad');
  });
  it('rechaza propuestas incompletas antes de consultar restricciones', () => {
    const input = fixture(),
      result = generarAG({ ...input, docentes: [] }, options);
    expect(() => validarPropuesta(input, result)).toThrow('incompleta');
  });
});
