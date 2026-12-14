import { Module } from '@nestjs/common';
import { PrismaModule } from '@database/prisma/prisma.module';
import { InstanciaService } from './instancia.service';
import { GeneradorService } from './generador.service';
import { GeneracionesRepository } from './generaciones.repository';
import { GeneracionesService, GENERATION_WORKER } from './generaciones.service';
import { GenerationApprovalService } from './generation-approval.service';
import { GeneracionesController } from './generaciones.controller';
import { ejecutarAGEnWorker } from './ag.runner';
import { ClassSessionContextGuard } from '../class-session-records/class-session-context.guard';

@Module({
  imports: [PrismaModule],
  controllers: [GeneracionesController],
  providers: [
    InstanciaService,
    GeneradorService,
    GeneracionesRepository,
    GeneracionesService,
    GenerationApprovalService,
    ClassSessionContextGuard,
    { provide: GENERATION_WORKER, useValue: ejecutarAGEnWorker },
  ],
  exports: [InstanciaService, GeneradorService, GeneracionesService],
})
export class GeneradorModule {}
