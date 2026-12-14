import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { generarAG } from './ag.engine';
import type { Instancia } from './instancia';
import type { OpcionesAG } from './ag.types';

export interface SolicitudWorkerAG {
  instancia: Instancia;
  opciones: OpcionesAG;
}

if (!isMainThread && parentPort) {
  const input = workerData as SolicitudWorkerAG;
  try {
    parentPort.postMessage({
      ok: true,
      resultado: generarAG(input.instancia, input.opciones),
    });
  } catch (error) {
    parentPort.postMessage({
      ok: false,
      error:
        error instanceof Error ? error.message : 'Error al generar horarios',
    });
  }
  parentPort.close();
}
