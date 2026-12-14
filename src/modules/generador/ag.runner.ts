import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import type { Instancia } from './instancia';
import type { OpcionesAG, ResultadoAG } from './ag.types';
import type { SolicitudWorkerAG } from './ag.worker';

export interface ControlAG {
  signal?: AbortSignal;
  timeoutMs?: number;
}
export function ejecutarAGEnWorker(
  instancia: Instancia,
  opciones: OpcionesAG = {},
  control: ControlAG = {},
): Promise<ResultadoAG> {
  const timeout = control.timeoutMs ?? 60000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 300000)
    return Promise.reject(new Error('timeoutMs debe estar entre 1 y 300000'));
  if (control.signal?.aborted)
    return Promise.reject(new Error('Generación cancelada'));
  return new Promise((resolve, reject) => {
    const workerData: SolicitudWorkerAG = { instancia, opciones };
    const worker = new Worker(join(__dirname, 'ag.worker.js'), {
      workerData,
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    let settled = false;
    const finish = (error?: Error, result?: ResultadoAG) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      control.signal?.removeEventListener('abort', abort);
      void worker.terminate().catch(() => undefined);
      if (error) reject(error);
      else resolve(result!);
    };
    const abort = () => finish(new Error('Generación cancelada'));
    const timer = setTimeout(
      () => finish(new Error('La generación excedió el tiempo máximo')),
      timeout,
    );
    worker.once(
      'message',
      (message: { ok: boolean; resultado?: ResultadoAG; error?: string }) => {
        if (message.ok && message.resultado)
          finish(undefined, message.resultado);
        else
          finish(
            new Error(
              message.error ?? 'El worker no devolvió un resultado válido',
            ),
          );
      },
    );
    worker.once('error', (error: Error) => finish(error));
    worker.once('exit', (code) => {
      if (!settled)
        finish(new Error(`El worker finalizó sin resultado (código ${code})`));
    });
    control.signal?.addEventListener('abort', abort, { once: true });
    if (control.signal?.aborted) abort();
  });
}
