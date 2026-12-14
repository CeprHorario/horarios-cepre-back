import type { Instancia } from './instancia';
import type { OpcionesAG, OrdenSalones, ResultadoAG } from './ag.types';
import { parametrosAG } from './ag.params';
import { Aleatorio } from './ag.random';
import { evolucionar } from './ag.population';
import {
  construirSalones,
  cruzarPorSalon,
  mutarOrden,
  prepararAG,
} from './ag.constructor';
import {
  asignarDocentes,
  mutarPreferencias,
  preferenciasIniciales,
} from './ag.assignment';
import { evaluarAptitud } from './ag.fitness';

/** Algoritmo puro de dos etapas. Solo el runner en worker lo invoca en producción. */
export function generarAG(
  instancia: Instancia,
  opciones: OpcionesAG = {},
): ResultadoAG {
  const params = parametrosAG(opciones),
    rng = new Aleatorio(params.semilla);
  const datos = prepararAG(instancia, params);
  const initial: OrdenSalones[] = [structuredClone(datos.porSalon)];
  while (initial.length < params.poblacion)
    initial.push(
      Object.fromEntries(
        Object.entries(datos.porSalon).map(([id, genes]) => [
          id,
          rng.mezclar(genes),
        ]),
      ),
    );
  const etapa1 = evolucionar(
    initial,
    (orden) => {
      const plan = construirSalones(datos, orden);
      // Look-ahead determinista para no favorecer horarios imposibles de cubrir.
      return evaluarAptitud(
        datos,
        plan,
        asignarDocentes(datos, plan, preferenciasIniciales(datos, plan)),
      ).costo;
    },
    (a, b) => cruzarPorSalon(a, b, rng),
    (genes) => mutarOrden(genes, rng),
    params,
    params.generacionesEtapa1,
    rng,
  );
  const plan = construirSalones(datos, etapa1.mejor);
  const preferences = [preferenciasIniciales(datos, plan)];
  while (preferences.length < params.poblacion)
    preferences.push(preferenciasIniciales(datos, plan, rng));
  const etapa2 = evolucionar(
    preferences,
    (genes) =>
      evaluarAptitud(datos, plan, asignarDocentes(datos, plan, genes)).costo,
    (a, b) => cruzarPorSalon(a, b, rng),
    (genes) => mutarPreferencias(genes, rng),
    params,
    params.generacionesEtapa2,
    rng,
  );
  const horarios = asignarDocentes(datos, plan, etapa2.mejor);
  const evaluation = evaluarAptitud(datos, plan, horarios);
  return {
    parametros: params,
    ...evaluation,
    factible:
      evaluation.metricas.sinUbicar === 0 &&
      evaluation.metricas.sinDocente === 0,
    horarios,
    diagnosticos: instancia.salones.flatMap((salon) => {
      const demanda = instancia.areas
        .find((area) => area.id === salon.areaId)!
        .horasPorCurso.reduce((sum, item) => sum + item.bloquesSemanales, 0);
      const capacidadSemanal =
        instancia.turnos.find((shift) => shift.id === salon.turnoId)!.bloques
          .length * params.dias.length;
      return demanda > capacidadSemanal
        ? [
            {
              codigo: 'DEMANDA_SUPERA_CAPACIDAD' as const,
              salonId: salon.id,
              demanda,
              capacidadSemanal,
            },
          ]
        : [];
    }),
    pendientes: [
      ...plan.sinUbicar.map((group) => ({
        grupoId: group.id,
        salonId: group.salonId,
        cursoId: group.cursoId,
        bloques: group.cantidad,
        motivo: 'SIN_HUECO' as const,
      })),
      ...plan.grupos
        .filter((group) =>
          horarios.some(
            (block) => block.grupoId === group.id && !block.teacherId,
          ),
        )
        .map((group) => ({
          grupoId: group.id,
          salonId: group.salonId,
          cursoId: group.cursoId,
          bloques: group.cantidad,
          motivo: 'SIN_DOCENTE_COMPATIBLE' as const,
        })),
    ],
    etapas: {
      construccion: etapa1.estadisticas,
      docentes: etapa2.estadisticas,
    },
  };
}
