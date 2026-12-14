import {
  ConflictException,
  Injectable,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InstanciaService } from './instancia.service';
import { ejecutarAGEnWorker, type ControlAG } from './ag.runner';
import type { OpcionesAG, ResultadoAG } from './ag.types';

@Injectable()
export class GeneradorService implements OnModuleDestroy {
  private ejecucion?: AbortController;
  constructor(private readonly instancias: InstanciaService) {}

  /** Devuelve una propuesta. Nunca crea/actualiza horarios ni docentes en BD. */
  async generar(
    opciones: OpcionesAG = {},
    control: ControlAG = {},
  ): Promise<ResultadoAG> {
    if (this.ejecucion)
      throw new ConflictException(
        'Ya hay una generación en ejecución; espera a que finalice',
      );
    const controller = new AbortController();
    this.ejecucion = controller;
    try {
      const instancia = await this.instancias.cargar();
      const signal = control.signal
        ? AbortSignal.any([controller.signal, control.signal])
        : controller.signal;
      return await ejecutarAGEnWorker(instancia, opciones, {
        signal,
        timeoutMs: control.timeoutMs,
      });
    } finally {
      this.ejecucion = undefined;
    }
  }
  onModuleDestroy() {
    this.ejecucion?.abort();
  }
}
