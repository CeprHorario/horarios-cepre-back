import type { OpcionesAG, ParametrosAG } from './ag.types';

export const DIAS_ACADEMICOS = [
  'Lunes',
  'Martes',
  'Miercoles',
  'Jueves',
  'Viernes',
  'Sabado',
  'Domingo',
] as const;
export function parametrosAG(options: OpcionesAG = {}): ParametrosAG {
  const result: ParametrosAG = {
    semilla: options.semilla ?? 1,
    poblacion: options.poblacion ?? 24,
    generacionesEtapa1: options.generacionesEtapa1 ?? 50,
    generacionesEtapa2: options.generacionesEtapa2 ?? 50,
    torneo: options.torneo ?? Math.min(3, options.poblacion ?? 24),
    elitismo: options.elitismo ?? Math.min(2, (options.poblacion ?? 24) - 1),
    probCruce: options.probCruce ?? 0.85,
    probMutacion: options.probMutacion ?? 0.25,
    paciencia: options.paciencia ?? 20,
    dias: [...(options.dias ?? DIAS_ACADEMICOS.slice(0, 6))],
    respetarAsignaciones: options.respetarAsignaciones ?? true,
    pesos: {
      sinUbicar: 100000,
      sinDocente: 10000,
      cargaPareja: 1,
      huecos: 0.1,
      salonesPorDocente: 2,
      puntajeEvaluacion: 1,
      ...options.pesos,
    },
  };
  const integer = (name: string, value: number, min: number, max: number) => {
    if (!Number.isSafeInteger(value) || value < min || value > max)
      throw new Error(`Parámetro ${name}: debe estar entre ${min} y ${max}`);
  };
  integer('poblacion', result.poblacion, 2, 200);
  integer('generacionesEtapa1', result.generacionesEtapa1, 0, 2000);
  integer('generacionesEtapa2', result.generacionesEtapa2, 0, 2000);
  integer('torneo', result.torneo, 2, result.poblacion);
  integer('elitismo', result.elitismo, 1, result.poblacion - 1);
  integer('paciencia', result.paciencia, 1, 2000);
  if (
    result.poblacion *
      (result.generacionesEtapa1 + result.generacionesEtapa2 + 2) >
    100000
  )
    throw new Error('Máximo 100000 evaluaciones por ejecución');
  for (const value of [result.probCruce, result.probMutacion])
    if (!Number.isFinite(value) || value < 0 || value > 1)
      throw new Error('Las probabilidades deben estar entre 0 y 1');
  if (typeof result.respetarAsignaciones !== 'boolean')
    throw new Error('respetarAsignaciones debe ser booleano');
  if (
    (typeof result.semilla !== 'number' ||
      !Number.isSafeInteger(result.semilla)) &&
    (typeof result.semilla !== 'string' ||
      !result.semilla.length ||
      result.semilla.length > 128)
  )
    throw new Error('Semilla inválida');
  if (
    !result.dias.length ||
    new Set(result.dias).size !== result.dias.length ||
    result.dias.some(
      (day) => !(DIAS_ACADEMICOS as readonly string[]).includes(day),
    )
  )
    throw new Error('Días académicos inválidos o duplicados');
  for (const value of Object.values(result.pesos))
    if (!Number.isFinite(value) || value < 0)
      throw new Error('Pesos inválidos');
  if (result.pesos.sinDocente <= 0 || result.pesos.sinUbicar <= 0)
    throw new Error(
      'Las penalizaciones de demanda no cubierta deben ser positivas',
    );
  return result;
}
