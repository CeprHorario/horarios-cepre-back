import { Aleatorio } from './ag.random';
import type { EtapaAG, ParametrosAG } from './ag.types';

export function torneo<T>(
  population: readonly { genes: T; costo: number }[],
  cantidad: number,
  rng: Aleatorio,
): T {
  let best = population[rng.entero(population.length)];
  for (let index = 1; index < cantidad; index++) {
    const candidate = population[rng.entero(population.length)];
    if (candidate.costo < best.costo) best = candidate;
  }
  return best.genes;
}

export function evolucionar<T>(
  initial: readonly T[],
  evaluate: (genes: T) => number,
  cross: (a: T, b: T) => T,
  mutate: (genes: T) => T,
  params: ParametrosAG,
  generations: number,
  rng: Aleatorio,
): { mejor: T; costo: number; estadisticas: EtapaAG } {
  let evaluations = 0;
  const assessed = (genes: T) => {
    const costo = evaluate(genes);
    evaluations++;
    if (!Number.isFinite(costo)) throw new Error('Aptitud no finita');
    return { genes, costo };
  };
  let population = initial.map(assessed).sort((a, b) => a.costo - b.costo);
  const history = [population[0].costo];
  let stale = 0;
  for (
    let generation = 0;
    generation < generations &&
    stale < params.paciencia &&
    population[0].costo > 0;
    generation++
  ) {
    const next = population.slice(0, params.elitismo);
    while (next.length < params.poblacion) {
      const parent = torneo(population, params.torneo, rng);
      let child =
        rng.siguiente() < params.probCruce
          ? cross(parent, torneo(population, params.torneo, rng))
          : structuredClone(parent);
      if (rng.siguiente() < params.probMutacion) child = mutate(child);
      next.push(assessed(child));
    }
    population = next.sort((a, b) => a.costo - b.costo);
    stale = population[0].costo < history.at(-1)! ? 0 : stale + 1;
    history.push(population[0].costo);
  }
  return {
    mejor: population[0].genes,
    costo: population[0].costo,
    estadisticas: {
      generaciones: history.length - 1,
      evaluaciones: evaluations,
      mejorCostoPorGeneracion: history,
    },
  };
}
